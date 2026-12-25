use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::broadcast;

use crate::protocol::{
    ARCADE_PENALTY_MS, ClaimRecord, ClaimStatus, ClientMessage, MAX_PEERS_PER_ROOM, MAX_ROOMS,
    MatchConfig, PlayerSnapshot, RoomPhase, RuleMode, ServerMessage, TEAM_SIZE, TIMEOUT_REVEAL_MS,
    is_valid_match_params, sanitize_player_name,
};

const ROOM_CHANNEL_CAPACITY: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutboundTarget {
    All,
    Only(u64),
}

#[derive(Clone, Debug)]
pub struct OutboundMessage {
    pub target: OutboundTarget,
    pub payload: String,
}

struct PlayerState {
    id: u64,
    slot: usize,
    team: usize,
    name: String,
    ready: bool,
    found_count: u16,
    wrong_tap_count: u16,
    streak: u16,
    best_streak: u16,
    durations_ms: Vec<u32>,
    lockout_until: Option<Instant>,
}

impl PlayerState {
    fn new(id: u64, slot: usize, team: usize, ready: bool) -> Self {
        Self {
            id,
            slot,
            team,
            name: format!("Player {}", slot + 1),
            ready,
            found_count: 0,
            wrong_tap_count: 0,
            streak: 0,
            best_streak: 0,
            durations_ms: Vec::new(),
            lockout_until: None,
        }
    }

    fn reset_match_stats(&mut self) {
        self.found_count = 0;
        self.wrong_tap_count = 0;
        self.streak = 0;
        self.best_streak = 0;
        self.durations_ms.clear();
        self.lockout_until = None;
    }

    fn snapshot(&self) -> PlayerSnapshot {
        let avg_ms = if self.durations_ms.is_empty() {
            0
        } else {
            let sum: u64 = self.durations_ms.iter().map(|&v| u64::from(v)).sum();
            ((sum as f64) / (self.durations_ms.len() as f64)).round() as u32
        };
        let fastest_ms = self.durations_ms.iter().copied().min().unwrap_or(0);
        PlayerSnapshot {
            id: self.id,
            slot: self.slot,
            team: self.team,
            name: self.name.clone(),
            ready: self.ready,
            found_count: self.found_count,
            wrong_tap_count: self.wrong_tap_count,
            streak: self.streak,
            best_streak: self.best_streak,
            avg_ms,
            fastest_ms,
        }
    }
}

struct RoomEntry {
    tx: broadcast::Sender<OutboundMessage>,
    host_id: u64,
    max_players: usize,
    team_mode: bool,
    phase: RoomPhase,
    players: Vec<PlayerState>,
    config: Option<MatchConfig>,
    target_queue: VecDeque<u16>,
    current_target: Option<u16>,
    claims: Vec<ClaimRecord>,
    claimed_values: HashSet<u16>,
    completed_count: usize,
    round_started_at: Option<Instant>,
    round_epoch: u64,
}

impl RoomEntry {
    fn new(tx: broadcast::Sender<OutboundMessage>, host_id: u64) -> Self {
        Self {
            tx,
            host_id,
            max_players: MAX_PEERS_PER_ROOM,
            team_mode: false,
            phase: RoomPhase::Lobby,
            players: Vec::new(),
            config: None,
            target_queue: VecDeque::new(),
            current_target: None,
            claims: Vec::new(),
            claimed_values: HashSet::new(),
            completed_count: 0,
            round_started_at: None,
            round_epoch: 0,
        }
    }

    fn next_free_slot(&self) -> Option<usize> {
        (0..self.max_players).find(|slot| self.players.iter().all(|p| p.slot != *slot))
    }

    fn player_snapshots(&self) -> Vec<PlayerSnapshot> {
        self.players.iter().map(PlayerState::snapshot).collect()
    }

    fn team_counts(&self) -> (usize, usize) {
        let t0 = self.players.iter().filter(|p| p.team == 0).count();
        let t1 = self.players.iter().filter(|p| p.team == 1).count();
        (t0, t1)
    }

    fn balanced_next_team(&self) -> usize {
        let (t0, t1) = self.team_counts();
        if t0 <= t1 { 0 } else { 1 }
    }

    fn rebalance_teams(&mut self) {
        for (idx, p) in self.players.iter_mut().enumerate() {
            p.team = idx % 2;
        }
    }

    fn broadcast_players_updated(&self) {
        send_msg(
            &self.tx,
            OutboundTarget::All,
            &ServerMessage::PlayersUpdated {
                host_id: self.host_id,
                max_players: self.max_players,
                team_mode: self.team_mode,
                players: self.player_snapshots(),
            },
        );
    }

    fn snapshot_message(&self, room_code: &str) -> ServerMessage {
        let elapsed_ms = self
            .round_started_at
            .map(|t| t.elapsed().as_millis() as u32)
            .unwrap_or(0);
        let remaining_ms = match self.phase {
            RoomPhase::Playing => self
                .config
                .as_ref()
                .map(|c| c.round_duration_ms.saturating_sub(elapsed_ms))
                .unwrap_or(0),
            RoomPhase::TimeoutReveal => (TIMEOUT_REVEAL_MS as u32).saturating_sub(elapsed_ms),
            RoomPhase::Lobby | RoomPhase::Finished => 0,
        };
        let slowest = if self.phase == RoomPhase::Finished {
            slowest_five(&self.claims)
        } else {
            Vec::new()
        };

        ServerMessage::RoomSnapshot {
            room_code: room_code.to_string(),
            host_id: self.host_id,
            max_players: self.max_players,
            team_mode: self.team_mode,
            phase: self.phase,
            players: self.player_snapshots(),
            config: self.config.clone(),
            claims: self.claims.clone(),
            current_target: self.current_target,
            remaining_ms,
            completed_count: self.completed_count,
            slowest,
        }
    }
}

#[derive(Clone, Default)]
pub struct RoomRegistry {
    rooms: Arc<Mutex<HashMap<String, RoomEntry>>>,
    next_conn_id: Arc<AtomicU64>,
}

pub enum JoinMode {
    Create,
    Join,
    Any,
}

pub enum JoinError {
    TooManyRooms,
    RoomFull,
    MatchInProgress,
    RoomNotFound,
    RoomAlreadyExists,
}

pub struct RoomJoin {
    pub conn_id: u64,
    pub slot: usize,
    pub rx: broadcast::Receiver<OutboundMessage>,
}

impl RoomRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn join_with_mode(&self, room_code: &str, mode: JoinMode) -> Result<RoomJoin, JoinError> {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let exists = guard.contains_key(room_code);
        match mode {
            JoinMode::Join if !exists => return Err(JoinError::RoomNotFound),
            JoinMode::Create if exists => return Err(JoinError::RoomAlreadyExists),
            _ => {}
        }
        if !exists && guard.len() >= MAX_ROOMS {
            return Err(JoinError::TooManyRooms);
        }

        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed) + 1;
        let entry = guard.entry(room_code.to_string()).or_insert_with(|| {
            let (tx, _) = broadcast::channel(ROOM_CHANNEL_CAPACITY);
            RoomEntry::new(tx, conn_id)
        });

        if entry.phase == RoomPhase::Playing || entry.phase == RoomPhase::TimeoutReveal {
            return Err(JoinError::MatchInProgress);
        }

        if entry.players.len() >= entry.max_players {
            return Err(JoinError::RoomFull);
        }
        let Some(slot) = entry.next_free_slot() else {
            return Err(JoinError::RoomFull);
        };

        let is_first = entry.players.is_empty();
        let team = entry.balanced_next_team();
        entry.players.push(PlayerState::new(conn_id, slot, team, is_first));
        entry.players.sort_by_key(|p| p.slot);
        if is_first {
            entry.host_id = conn_id;
        }

        let rx = entry.tx.subscribe();
        let snapshot = entry.snapshot_message(room_code);
        send_msg(&entry.tx, OutboundTarget::Only(conn_id), &snapshot);
        entry.broadcast_players_updated();

        Ok(RoomJoin { conn_id, slot, rx })
    }

    pub fn leave(&self, room_code: &str, conn_id: u64) -> usize {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(room_code) else {
            return 0;
        };

        entry.players.retain(|p| p.id != conn_id);
        let remaining = entry.players.len();
        if remaining == 0 {
            entry.round_epoch += 1;
            guard.remove(room_code);
            return 0;
        }

        if entry.host_id == conn_id {
            // Promote the earliest-connected remaining peer to host and ensure they are ready.
            if let Some(next_host_id) = entry.players.iter().min_by_key(|p| p.id).map(|p| p.id) {
                entry.host_id = next_host_id;
                if let Some(host_player) = entry.players.iter_mut().find(|p| p.id == next_host_id) {
                    host_player.ready = true;
                }
            }
        }
        entry.broadcast_players_updated();
        remaining
    }

    pub fn handle_client_message(&self, room_code: &str, conn_id: u64, msg: ClientMessage) {
        match msg {
            ClientMessage::Join { name } => self.handle_join_name(room_code, conn_id, name),
            ClientMessage::SetReady { ready } => self.handle_set_ready(room_code, conn_id, ready),
            ClientMessage::SetMaxPlayers { max_players } => {
                self.handle_set_max_players(room_code, conn_id, max_players)
            }
            ClientMessage::SetTeamMode { team_mode } => {
                self.handle_set_team_mode(room_code, conn_id, team_mode)
            }
            ClientMessage::SetTeam { team } => self.handle_set_team(room_code, conn_id, team),
            ClientMessage::StartMatch {
                max_number,
                round_duration_ms,
                layout,
                rule_mode,
                board_seed,
                team_mode,
            } => self.handle_start_match(
                room_code,
                conn_id,
                MatchConfig {
                    max_number,
                    round_duration_ms,
                    layout,
                    rule_mode,
                    board_seed: if board_seed == 0 { 1 } else { board_seed },
                    team_mode,
                },
            ),
            ClientMessage::ClaimNumber { value } => {
                self.handle_claim_number(room_code, conn_id, value)
            }
            ClientMessage::ReturnLobby => self.handle_return_lobby(room_code, conn_id),
        }
    }

    fn handle_join_name(&self, room_code: &str, conn_id: u64, raw_name: String) {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(room_code) else {
            return;
        };
        if let Some(player) = entry.players.iter_mut().find(|p| p.id == conn_id) {
            player.name = sanitize_player_name(&raw_name, player.slot);
            entry.broadcast_players_updated();
        }
    }

    fn handle_set_ready(&self, room_code: &str, conn_id: u64, ready: bool) {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(room_code) else {
            return;
        };
        if entry.phase != RoomPhase::Lobby && entry.phase != RoomPhase::Finished {
            return;
        }
        let host_id = entry.host_id;
        if let Some(player) = entry.players.iter_mut().find(|p| p.id == conn_id) {
            player.ready = if conn_id == host_id { true } else { ready };
            entry.broadcast_players_updated();
        }
    }

    fn handle_set_max_players(&self, room_code: &str, conn_id: u64, max_players: usize) {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(room_code) else {
            return;
        };
        if entry.host_id != conn_id || entry.phase != RoomPhase::Lobby {
            return;
        }
        if entry.team_mode && max_players != MAX_PEERS_PER_ROOM {
            send_msg(
                &entry.tx,
                OutboundTarget::Only(conn_id),
                &ServerMessage::ErrorMessage {
                    message: "Teams (2v2) requires 4 players.".to_string(),
                },
            );
            return;
        }
        if !(2..=MAX_PEERS_PER_ROOM).contains(&max_players) {
            return;
        }
        if max_players < entry.players.len() {
            send_msg(
                &entry.tx,
                OutboundTarget::Only(conn_id),
                &ServerMessage::ErrorMessage {
                    message: format!("Already have {} players in room.", entry.players.len()),
                },
            );
            return;
        }
        entry.max_players = max_players;
        entry.broadcast_players_updated();
    }

    fn handle_set_team_mode(&self, room_code: &str, conn_id: u64, team_mode: bool) {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(room_code) else {
            return;
        };
        if entry.host_id != conn_id || entry.phase != RoomPhase::Lobby {
            return;
        }
        entry.team_mode = team_mode;
        if team_mode {
            entry.max_players = MAX_PEERS_PER_ROOM;
            entry.rebalance_teams();
        }
        entry.broadcast_players_updated();
    }

    fn handle_set_team(&self, room_code: &str, conn_id: u64, team: usize) {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(room_code) else {
            return;
        };
        if entry.phase != RoomPhase::Lobby || !entry.team_mode || team > 1 {
            return;
        }
        let Some(idx) = entry.players.iter().position(|p| p.id == conn_id) else {
            return;
        };
        if entry.players[idx].team == team {
            return;
        }
        let (t0, t1) = entry.team_counts();
        let target_count = if team == 0 { t0 } else { t1 };
        if target_count >= TEAM_SIZE {
            send_msg(
                &entry.tx,
                OutboundTarget::Only(conn_id),
                &ServerMessage::ErrorMessage {
                    message: format!("Team {} is already full (2/2).", team + 1),
                },
            );
            return;
        }
        entry.players[idx].team = team;
        entry.broadcast_players_updated();
    }

    fn handle_return_lobby(&self, room_code: &str, conn_id: u64) {
        let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = guard.get_mut(room_code) else {
            return;
        };
        if entry.host_id != conn_id {
            send_msg(
                &entry.tx,
                OutboundTarget::Only(conn_id),
                &ServerMessage::ErrorMessage {
                    message: "Only the room host can return to the lobby.".to_string(),
                },
            );
            return;
        }
        entry.phase = RoomPhase::Lobby;
        entry.current_target = None;
        entry.target_queue.clear();
        entry.claims.clear();
        entry.claimed_values.clear();
        entry.completed_count = 0;
        entry.round_started_at = None;
        entry.round_epoch += 1;
        let host_id = entry.host_id;
        for p in &mut entry.players {
            p.reset_match_stats();
            p.ready = p.id == host_id;
        }
        let snapshot = entry.snapshot_message(room_code);
        send_msg(&entry.tx, OutboundTarget::All, &snapshot);
    }

    fn handle_start_match(&self, room_code: &str, conn_id: u64, config: MatchConfig) {
        let spawn_info = {
            let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(room_code) else {
                return;
            };
            if !is_valid_match_params(config.max_number, config.round_duration_ms) {
                send_msg(
                    &entry.tx,
                    OutboundTarget::Only(conn_id),
                    &ServerMessage::ErrorMessage {
                        message: "Invalid match timer or number range.".to_string(),
                    },
                );
                return;
            }
            if entry.host_id != conn_id {
                send_msg(
                    &entry.tx,
                    OutboundTarget::Only(conn_id),
                    &ServerMessage::ErrorMessage {
                        message: "Only the room host can start the match.".to_string(),
                    },
                );
                return;
            }
            if entry.phase != RoomPhase::Lobby && entry.phase != RoomPhase::Finished {
                return;
            }
            let min_required = if entry.team_mode { MAX_PEERS_PER_ROOM } else { 2 };
            if entry.players.len() < min_required {
                send_msg(
                    &entry.tx,
                    OutboundTarget::Only(conn_id),
                    &ServerMessage::ErrorMessage {
                        message: if entry.team_mode {
                            "Teams (2v2) requires 4 players to start.".to_string()
                        } else {
                            "Waiting for at least 2 players to join.".to_string()
                        },
                    },
                );
                return;
            }
            if entry.team_mode {
                let (t0, t1) = entry.team_counts();
                if t0 != TEAM_SIZE || t1 != TEAM_SIZE {
                    send_msg(
                        &entry.tx,
                        OutboundTarget::Only(conn_id),
                        &ServerMessage::ErrorMessage {
                            message: "Each team must have 2 players.".to_string(),
                        },
                    );
                    return;
                }
            }
            if !entry.players.iter().all(|p| p.id == entry.host_id || p.ready) {
                send_msg(
                    &entry.tx,
                    OutboundTarget::Only(conn_id),
                    &ServerMessage::ErrorMessage {
                        message: "Waiting for all joined players to mark Ready.".to_string(),
                    },
                );
                return;
            }

            for p in &mut entry.players {
                p.reset_match_stats();
            }

            let mut queue = build_target_queue(config.max_number, config.board_seed);
            let first_target = queue.pop_front();
            let round_duration_ms = config.round_duration_ms;

            let mut effective_config = config;
            effective_config.team_mode = entry.team_mode;
            entry.config = Some(effective_config);
            entry.target_queue = queue;
            entry.current_target = first_target;
            entry.claims.clear();
            entry.claimed_values.clear();
            entry.completed_count = 0;
            entry.round_epoch += 1;

            let info = if first_target.is_some() {
                entry.phase = RoomPhase::Playing;
                entry.round_started_at = Some(Instant::now());
                Some((entry.round_epoch, round_duration_ms))
            } else {
                entry.phase = RoomPhase::Finished;
                entry.round_started_at = None;
                None
            };

            let snapshot = entry.snapshot_message(room_code);
            send_msg(&entry.tx, OutboundTarget::All, &snapshot);
            info
        };

        if let Some((epoch, duration_ms)) = spawn_info {
            self.spawn_round_timer(room_code.to_string(), epoch, duration_ms);
        }
    }

    fn handle_claim_number(&self, room_code: &str, conn_id: u64, value: u16) {
        let spawn_info = {
            let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(room_code) else {
                return;
            };
            if entry.phase != RoomPhase::Playing {
                return;
            }
            let Some(config) = entry.config.clone() else {
                return;
            };
            if value == 0 || value > config.max_number {
                return;
            }
            // Ignore stale taps for a number that was just claimed or timed out.
            if entry.claimed_values.contains(&value) {
                return;
            }

            let now = Instant::now();
            let Some(player_idx) = entry.players.iter().position(|p| p.id == conn_id) else {
                return;
            };
            if config.rule_mode == RuleMode::Arcade {
                if let Some(until) = entry.players[player_idx].lockout_until {
                    if now < until {
                        return;
                    }
                }
            }

            if entry.current_target == Some(value) {
                let elapsed_ms = entry
                    .round_started_at
                    .map(|t| (t.elapsed().as_millis() as u32).min(config.round_duration_ms))
                    .unwrap_or(0);

                let (player_name, claim_slot) = {
                    let p = &mut entry.players[player_idx];
                    p.found_count += 1;
                    p.streak += 1;
                    if p.streak > p.best_streak {
                        p.best_streak = p.streak;
                    }
                    p.durations_ms.push(elapsed_ms);
                    let visual_slot = if config.team_mode { p.team } else { p.slot };
                    (p.name.clone(), visual_slot)
                };

                entry.claimed_values.insert(value);
                entry.claims.push(ClaimRecord {
                    value,
                    status: ClaimStatus::Found,
                    player_id: Some(conn_id),
                    player_name: Some(player_name.clone()),
                    slot: Some(claim_slot),
                    duration_ms: elapsed_ms,
                });
                entry.completed_count += 1;
                entry.round_epoch += 1;

                let next_target = entry.target_queue.pop_front();
                let (finished, slowest, info) = if let Some(next) = next_target {
                    entry.current_target = Some(next);
                    entry.round_started_at = Some(now);
                    (false, Vec::new(), Some((entry.round_epoch, config.round_duration_ms)))
                } else {
                    entry.current_target = None;
                    entry.phase = RoomPhase::Finished;
                    entry.round_started_at = None;
                    (true, slowest_five(&entry.claims), None)
                };

                let msg = ServerMessage::NumberClaimed {
                    value,
                    player_id: conn_id,
                    player_name,
                    slot: claim_slot,
                    elapsed_ms,
                    next_target,
                    round_duration_ms: config.round_duration_ms,
                    completed_count: entry.completed_count,
                    players: entry.player_snapshots(),
                    finished,
                    slowest,
                };
                send_msg(&entry.tx, OutboundTarget::All, &msg);
                info
            } else {
                let penalty_ms = if config.rule_mode == RuleMode::Arcade {
                    ARCADE_PENALTY_MS
                } else {
                    0
                };
                {
                    let p = &mut entry.players[player_idx];
                    p.wrong_tap_count += 1;
                    p.streak = 0;
                    if penalty_ms > 0 {
                        p.lockout_until = Some(now + Duration::from_millis(u64::from(penalty_ms)));
                    }
                }
                let msg = ServerMessage::WrongTap {
                    player_id: conn_id,
                    value,
                    penalty_ms,
                    players: entry.player_snapshots(),
                };
                send_msg(&entry.tx, OutboundTarget::All, &msg);
                None
            }
        };

        if let Some((epoch, duration_ms)) = spawn_info {
            self.spawn_round_timer(room_code.to_string(), epoch, duration_ms);
        }
    }

    fn handle_round_timeout(&self, room_code: &str, expected_epoch: u64) {
        let reveal_epoch = {
            let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(room_code) else {
                return;
            };
            if entry.phase != RoomPhase::Playing || entry.round_epoch != expected_epoch {
                return;
            }
            let Some(missed_value) = entry.current_target else {
                return;
            };
            let round_duration_ms = entry
                .config
                .as_ref()
                .map(|c| c.round_duration_ms)
                .unwrap_or(15_000);

            for p in &mut entry.players {
                p.streak = 0;
            }
            entry.claimed_values.insert(missed_value);
            entry.claims.push(ClaimRecord {
                value: missed_value,
                status: ClaimStatus::Missed,
                player_id: None,
                player_name: None,
                slot: None,
                duration_ms: round_duration_ms,
            });
            entry.completed_count += 1;
            entry.phase = RoomPhase::TimeoutReveal;
            entry.round_started_at = Some(Instant::now());
            entry.round_epoch += 1;
            let next_epoch = entry.round_epoch;

            let msg = ServerMessage::RoundTimedOut {
                missed_value,
                players: entry.player_snapshots(),
                completed_count: entry.completed_count,
                reveal_ms: TIMEOUT_REVEAL_MS as u32,
            };
            send_msg(&entry.tx, OutboundTarget::All, &msg);
            next_epoch
        };

        self.spawn_reveal_timer(room_code.to_string(), reveal_epoch);
    }

    fn advance_after_timeout(&self, room_code: &str, expected_epoch: u64) {
        let spawn_info = {
            let mut guard = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get_mut(room_code) else {
                return;
            };
            if entry.phase != RoomPhase::TimeoutReveal || entry.round_epoch != expected_epoch {
                return;
            }
            let round_duration_ms = entry
                .config
                .as_ref()
                .map(|c| c.round_duration_ms)
                .unwrap_or(15_000);

            entry.round_epoch += 1;
            if let Some(next_target) = entry.target_queue.pop_front() {
                entry.current_target = Some(next_target);
                entry.phase = RoomPhase::Playing;
                entry.round_started_at = Some(Instant::now());
                send_msg(
                    &entry.tx,
                    OutboundTarget::All,
                    &ServerMessage::NextRound {
                        current_target: next_target,
                        round_duration_ms,
                    },
                );
                Some((entry.round_epoch, round_duration_ms))
            } else {
                entry.current_target = None;
                entry.phase = RoomPhase::Finished;
                entry.round_started_at = None;
                send_msg(
                    &entry.tx,
                    OutboundTarget::All,
                    &ServerMessage::MatchFinished {
                        players: entry.player_snapshots(),
                        slowest: slowest_five(&entry.claims),
                    },
                );
                None
            }
        };

        if let Some((epoch, duration_ms)) = spawn_info {
            self.spawn_round_timer(room_code.to_string(), epoch, duration_ms);
        }
    }

    fn spawn_round_timer(&self, room_code: String, epoch: u64, duration_ms: u32) {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let registry = self.clone();
            handle.spawn(async move {
                tokio::time::sleep(Duration::from_millis(u64::from(duration_ms))).await;
                registry.handle_round_timeout(&room_code, epoch);
            });
        }
    }

    fn spawn_reveal_timer(&self, room_code: String, epoch: u64) {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let registry = self.clone();
            handle.spawn(async move {
                tokio::time::sleep(Duration::from_millis(TIMEOUT_REVEAL_MS)).await;
                registry.advance_after_timeout(&room_code, epoch);
            });
        }
    }

    pub fn active_room_count(&self) -> usize {
        self.rooms.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

fn send_msg(tx: &broadcast::Sender<OutboundMessage>, target: OutboundTarget, msg: &ServerMessage) {
    if let Ok(payload) = serde_json::to_string(msg) {
        let _ = tx.send(OutboundMessage { target, payload });
    }
}

fn slowest_five(claims: &[ClaimRecord]) -> Vec<ClaimRecord> {
    let mut found: Vec<ClaimRecord> = claims
        .iter()
        .filter(|c| c.status == ClaimStatus::Found)
        .cloned()
        .collect();
    found.sort_by(|a, b| b.duration_ms.cmp(&a.duration_ms));
    found.truncate(5);
    found
}

/// Deterministic target shuffle matching `BoardGenerator.buildTargetQueue` in JS.
fn build_target_queue(max_number: u16, seed: u32) -> VecDeque<u16> {
    let norm = if seed == 0 { 1 } else { seed };
    let mut state = norm ^ 0x5dee_ce66;
    if state == 0 {
        state = 1;
    }

    let mut values: Vec<u16> = (1..=max_number).collect();
    for i in (1..values.len()).rev() {
        let rng = mulberry32_next(&mut state);
        let j = (rng * ((i + 1) as f64)).floor() as usize;
        values.swap(i, j);
    }
    VecDeque::from(values)
}

fn mulberry32_next(state: &mut u32) -> f64 {
    *state = state.wrapping_add(0x6d2b_79f5);
    let mut t = (*state ^ (*state >> 15)).wrapping_mul(1 | *state);
    t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
    ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::BoardLayout;

    #[test]
    fn registry_creates_isolates_cleans_up_and_promotes_host() {
        let reg = RoomRegistry::new();
        let j1 = reg.join_with_mode("ALPHA", JoinMode::Any).ok().expect("join 1");
        let j2 = reg.join_with_mode("ALPHA", JoinMode::Any).ok().expect("join 2");
        assert_eq!(j1.slot, 0);
        assert_eq!(j2.slot, 1);
        assert_eq!(reg.active_room_count(), 1);

        assert_eq!(reg.leave("ALPHA", j1.conn_id), 1);
        // After slot 0 leaves, next join reuses slot 0 and host was promoted to j2.
        let j3 = reg.join_with_mode("ALPHA", JoinMode::Any).ok().expect("join 3");
        assert_eq!(j3.slot, 0);

        assert_eq!(reg.leave("ALPHA", j2.conn_id), 1);
        assert_eq!(reg.leave("ALPHA", j3.conn_id), 0);
        assert_eq!(reg.active_room_count(), 0);
    }

    #[test]
    fn registry_enforces_room_peer_cap() {
        let reg = RoomRegistry::new();
        for _ in 0..MAX_PEERS_PER_ROOM {
            assert!(reg.join_with_mode("CROWD", JoinMode::Any).is_ok());
        }
        assert!(matches!(
            reg.join_with_mode("CROWD", JoinMode::Any),
            Err(JoinError::RoomFull)
        ));
    }

    #[tokio::test]
    async fn simultaneous_claim_awards_first_and_ignores_stale_second_tap() {
        let reg = RoomRegistry::new();
        let mut j1 = reg.join_with_mode("RACE1", JoinMode::Any).ok().expect("p1");
        let mut j2 = reg.join_with_mode("RACE1", JoinMode::Any).ok().expect("p2");
        reg.handle_client_message(
            "RACE1",
            j1.conn_id,
            ClientMessage::Join {
                name: "Alice".to_string(),
            },
        );
        reg.handle_client_message(
            "RACE1",
            j2.conn_id,
            ClientMessage::Join {
                name: "Bob".to_string(),
            },
        );
        reg.handle_client_message("RACE1", j2.conn_id, ClientMessage::SetReady { ready: true });
        reg.handle_client_message(
            "RACE1",
            j1.conn_id,
            ClientMessage::StartMatch {
                max_number: 2,
                round_duration_ms: 15_000,
                layout: BoardLayout::ScatteredField,
                rule_mode: RuleMode::Arcade,
                board_seed: 42,
                team_mode: false,
            },
        );

        // Latecomer cannot enter an active match once started.
        assert!(matches!(
            reg.join_with_mode("RACE1", JoinMode::Join),
            Err(JoinError::MatchInProgress)
        ));

        let target = {
            let guard = reg.rooms.lock().unwrap();
            guard.get("RACE1").unwrap().current_target.unwrap()
        };

        // Both players tap the same target simultaneously: j1 wins, j2's stale tap is ignored.
        reg.handle_client_message("RACE1", j1.conn_id, ClientMessage::ClaimNumber { value: target });
        reg.handle_client_message("RACE1", j2.conn_id, ClientMessage::ClaimNumber { value: target });

        let guard = reg.rooms.lock().unwrap();
        let room = guard.get("RACE1").unwrap();
        let alice = room.players.iter().find(|p| p.id == j1.conn_id).unwrap();
        let bob = room.players.iter().find(|p| p.id == j2.conn_id).unwrap();
        assert_eq!(alice.found_count, 1);
        assert_eq!(bob.found_count, 0);
        assert_eq!(bob.wrong_tap_count, 0);

        // Drain channel to silence unused warnings cleanly.
        let _ = j1.rx.try_recv();
        let _ = j2.rx.try_recv();
    }

    #[tokio::test]
    async fn round_timeout_reveals_and_advances_to_next_target() {
        let reg = RoomRegistry::new();
        let j1 = reg.join_with_mode("TIME1", JoinMode::Any).ok().expect("p1");
        let j2 = reg.join_with_mode("TIME1", JoinMode::Any).ok().expect("p2");
        // Host cannot start until joined player marks Ready.
        reg.handle_client_message(
            "TIME1",
            j1.conn_id,
            ClientMessage::StartMatch {
                max_number: 2,
                round_duration_ms: 1_000,
                layout: BoardLayout::ShuffledGrid,
                rule_mode: RuleMode::Focus,
                board_seed: 7,
                team_mode: false,
            },
        );
        assert_eq!(reg.rooms.lock().unwrap().get("TIME1").unwrap().phase, RoomPhase::Lobby);

        reg.handle_client_message("TIME1", j2.conn_id, ClientMessage::SetReady { ready: true });
        reg.handle_client_message(
            "TIME1",
            j1.conn_id,
            ClientMessage::StartMatch {
                max_number: 2,
                round_duration_ms: 1_000,
                layout: BoardLayout::ShuffledGrid,
                rule_mode: RuleMode::Focus,
                board_seed: 7,
                team_mode: false,
            },
        );

        let (epoch, first_target) = {
            let guard = reg.rooms.lock().unwrap();
            let room = guard.get("TIME1").unwrap();
            (room.round_epoch, room.current_target.unwrap())
        };

        reg.handle_round_timeout("TIME1", epoch);
        let reveal_epoch = {
            let guard = reg.rooms.lock().unwrap();
            let room = guard.get("TIME1").unwrap();
            assert_eq!(room.phase, RoomPhase::TimeoutReveal);
            assert_eq!(room.completed_count, 1);
            assert!(room.claimed_values.contains(&first_target));
            room.round_epoch
        };

        reg.advance_after_timeout("TIME1", reveal_epoch);
        {
            let guard = reg.rooms.lock().unwrap();
            let room = guard.get("TIME1").unwrap();
            assert_eq!(room.phase, RoomPhase::Playing);
            assert_ne!(room.current_target, Some(first_target));
        }
    }

    #[test]
    fn join_mode_distinguishes_create_and_join() {
        let reg = RoomRegistry::new();
        assert!(matches!(
            reg.join_with_mode("MISS1", JoinMode::Join),
            Err(JoinError::RoomNotFound)
        ));
        assert!(reg.join_with_mode("NEW1", JoinMode::Create).is_ok());
        assert!(matches!(
            reg.join_with_mode("NEW1", JoinMode::Create),
            Err(JoinError::RoomAlreadyExists)
        ));
        assert!(reg.join_with_mode("NEW1", JoinMode::Join).is_ok());
    }

    #[test]
    fn target_queue_is_deterministic_permutation() {
        let q1 = build_target_queue(10, 42);
        let q2 = build_target_queue(10, 42);
        assert_eq!(q1, q2);
        let mut sorted: Vec<u16> = q1.into_iter().collect();
        sorted.sort();
        assert_eq!(sorted, (1..=10).collect::<Vec<_>>());
    }

    #[tokio::test]
    async fn team_mode_requires_four_balanced_players_and_uses_team_slot_colors() {
        let reg = RoomRegistry::new();
        let j1 = reg.join_with_mode("TEAM1", JoinMode::Create).ok().expect("p1");
        let j2 = reg.join_with_mode("TEAM1", JoinMode::Join).ok().expect("p2");
        let j3 = reg.join_with_mode("TEAM1", JoinMode::Join).ok().expect("p3");

        reg.handle_client_message("TEAM1", j1.conn_id, ClientMessage::SetTeamMode { team_mode: true });
        reg.handle_client_message("TEAM1", j2.conn_id, ClientMessage::SetReady { ready: true });
        reg.handle_client_message("TEAM1", j3.conn_id, ClientMessage::SetReady { ready: true });

        // Cannot start with only 3 players when team mode is active.
        reg.handle_client_message(
            "TEAM1",
            j1.conn_id,
            ClientMessage::StartMatch {
                max_number: 4,
                round_duration_ms: 15_000,
                layout: BoardLayout::ScatteredField,
                rule_mode: RuleMode::Focus,
                board_seed: 99,
                team_mode: true,
            },
        );
        assert_eq!(reg.rooms.lock().unwrap().get("TEAM1").unwrap().phase, RoomPhase::Lobby);

        let j4 = reg.join_with_mode("TEAM1", JoinMode::Join).ok().expect("p4");
        reg.handle_client_message("TEAM1", j4.conn_id, ClientMessage::SetReady { ready: true });

        // Team 0 already has 2 players (j1, j3), so j2 attempting to join Team 0 is rejected.
        reg.handle_client_message("TEAM1", j2.conn_id, ClientMessage::SetTeam { team: 0 });
        {
            let guard = reg.rooms.lock().unwrap();
            let room = guard.get("TEAM1").unwrap();
            assert_eq!(room.team_counts(), (2, 2));
            assert_eq!(room.players.iter().find(|p| p.id == j2.conn_id).unwrap().team, 1);
        }

        reg.handle_client_message(
            "TEAM1",
            j1.conn_id,
            ClientMessage::StartMatch {
                max_number: 4,
                round_duration_ms: 15_000,
                layout: BoardLayout::ScatteredField,
                rule_mode: RuleMode::Focus,
                board_seed: 99,
                team_mode: true,
            },
        );

        let (t1, t2) = {
            let guard = reg.rooms.lock().unwrap();
            let room = guard.get("TEAM1").unwrap();
            assert_eq!(room.phase, RoomPhase::Playing);
            (room.current_target.unwrap(), room.target_queue[0])
        };

        // Player in slot 2 (Team 0) and player in slot 3 (Team 1) claim numbers:
        // their ClaimRecord slots should be team IDs 0 and 1 respectively.
        reg.handle_client_message("TEAM1", j3.conn_id, ClientMessage::ClaimNumber { value: t1 });
        reg.handle_client_message("TEAM1", j4.conn_id, ClientMessage::ClaimNumber { value: t2 });

        let guard = reg.rooms.lock().unwrap();
        let room = guard.get("TEAM1").unwrap();
        assert_eq!(room.claims.len(), 2);
        assert_eq!(room.claims[0].slot, Some(0));
        assert_eq!(room.claims[1].slot, Some(1));
    }
}
