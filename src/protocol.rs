use serde::{Deserialize, Serialize};

pub const MAX_ROOMS: usize = 1000;
pub const MAX_PEERS_PER_ROOM: usize = 4;
pub const MAX_WS_MESSAGE_BYTES: usize = 16 * 1024;
pub const TIMEOUT_REVEAL_MS: u64 = 1200;
pub const ARCADE_PENALTY_MS: u32 = 2000;

fn default_unlocked() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BoardLayout {
    #[serde(rename = "SCATTERED_FIELD")]
    ScatteredField,
    #[serde(rename = "SHUFFLED_GRID")]
    ShuffledGrid,
    #[serde(rename = "HONEYCOMB_GRID")]
    HoneycombGrid,
    #[serde(rename = "CHAOS_SCATTER")]
    ChaosScatter,
    #[serde(rename = "CONSTELLATIONS")]
    Constellations,
    #[serde(rename = "CLASSIC_CIRCLE")]
    ClassicCircle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RuleMode {
    #[serde(rename = "FOCUS")]
    Focus,
    #[serde(rename = "ARCADE")]
    Arcade,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RoomPhase {
    #[serde(rename = "LOBBY")]
    Lobby,
    #[serde(rename = "PLAYING")]
    Playing,
    #[serde(rename = "TIMEOUT_REVEAL")]
    TimeoutReveal,
    #[serde(rename = "FINISHED")]
    Finished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClaimStatus {
    #[serde(rename = "FOUND")]
    Found,
    #[serde(rename = "MISSED")]
    Missed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchConfig {
    pub max_number: u16,
    pub round_duration_ms: u32,
    pub layout: BoardLayout,
    pub rule_mode: RuleMode,
    pub board_seed: u32,
    #[serde(default)]
    pub team_mode: bool,
    #[serde(default)]
    pub handicap_points: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSnapshot {
    pub id: u64,
    pub slot: usize,
    #[serde(default)]
    pub team: usize,
    pub name: String,
    pub ready: bool,
    #[serde(default)]
    pub late_start: bool,
    #[serde(default = "default_unlocked")]
    pub unlocked: bool,
    pub found_count: u16,
    pub wrong_tap_count: u16,
    pub streak: u16,
    pub best_streak: u16,
    pub avg_ms: u32,
    pub fastest_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimRecord {
    pub value: u16,
    pub status: ClaimStatus,
    pub player_id: Option<u64>,
    pub player_name: Option<String>,
    pub slot: Option<usize>,
    pub duration_ms: u32,
}

/// Messages sent from browser clients to the WebSocket room server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ClientMessage {
    #[serde(rename_all = "camelCase")]
    Join { name: String },
    #[serde(rename_all = "camelCase")]
    SetReady { ready: bool },
    #[serde(rename_all = "camelCase")]
    SetMaxPlayers { max_players: usize },
    #[serde(rename_all = "camelCase")]
    SetTeamMode { team_mode: bool },
    #[serde(rename_all = "camelCase")]
    SetTeam { team: usize },
    #[serde(rename_all = "camelCase")]
    SetHandicapPoints { points: u16 },
    #[serde(rename_all = "camelCase")]
    SetPlayerLateStart { player_id: u64, late_start: bool },
    #[serde(rename_all = "camelCase")]
    SetTeamLateStart { team: Option<usize> },
    #[serde(rename_all = "camelCase")]
    StartMatch {
        max_number: u16,
        round_duration_ms: u32,
        layout: BoardLayout,
        rule_mode: RuleMode,
        board_seed: u32,
        #[serde(default)]
        team_mode: bool,
        #[serde(default)]
        handicap_points: Option<u16>,
    },
    #[serde(rename_all = "camelCase")]
    ClaimNumber { value: u16 },
    ReturnLobby,
}

/// Authoritative room state and event messages emitted by the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ServerMessage {
    #[serde(rename_all = "camelCase")]
    Welcome {
        room_code: String,
        player_id: u64,
        slot: usize,
    },
    #[serde(rename_all = "camelCase")]
    RoomSnapshot {
        room_code: String,
        host_id: u64,
        max_players: usize,
        team_mode: bool,
        #[serde(default)]
        handicap_points: u16,
        #[serde(default)]
        late_team: Option<usize>,
        phase: RoomPhase,
        players: Vec<PlayerSnapshot>,
        config: Option<MatchConfig>,
        claims: Vec<ClaimRecord>,
        current_target: Option<u16>,
        remaining_ms: u32,
        completed_count: usize,
        slowest: Vec<ClaimRecord>,
    },
    #[serde(rename_all = "camelCase")]
    NumberClaimed {
        value: u16,
        player_id: u64,
        player_name: String,
        slot: usize,
        elapsed_ms: u32,
        next_target: Option<u16>,
        round_duration_ms: u32,
        completed_count: usize,
        players: Vec<PlayerSnapshot>,
        finished: bool,
        slowest: Vec<ClaimRecord>,
    },
    #[serde(rename_all = "camelCase")]
    WrongTap {
        player_id: u64,
        value: u16,
        penalty_ms: u32,
        players: Vec<PlayerSnapshot>,
    },
    #[serde(rename_all = "camelCase")]
    RoundTimedOut {
        missed_value: u16,
        players: Vec<PlayerSnapshot>,
        completed_count: usize,
        reveal_ms: u32,
    },
    #[serde(rename_all = "camelCase")]
    NextRound {
        current_target: u16,
        round_duration_ms: u32,
    },
    #[serde(rename_all = "camelCase")]
    MatchFinished {
        players: Vec<PlayerSnapshot>,
        slowest: Vec<ClaimRecord>,
    },
    #[serde(rename_all = "camelCase")]
    PlayersUpdated {
        host_id: u64,
        max_players: usize,
        team_mode: bool,
        #[serde(default)]
        handicap_points: u16,
        #[serde(default)]
        late_team: Option<usize>,
        players: Vec<PlayerSnapshot>,
    },
    #[serde(rename_all = "camelCase")]
    ErrorMessage { message: String },
}

pub fn is_valid_match_params(max_number: u16, round_duration_ms: u32) -> bool {
    (1..=1000).contains(&max_number) && (1_000..=300_000).contains(&round_duration_ms)
}

/// Normalizes a room code to uppercase ASCII if it is 3..=24 characters of `[A-Za-z0-9_-]`.
pub fn normalize_room_code(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if !(3..=24).contains(&trimmed.len()) {
        return None;
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    Some(trimmed.to_ascii_uppercase())
}

/// Sanitizes a player display name (no control chars, max 18 chars, safe fallback).
pub fn sanitize_player_name(raw: &str, fallback_slot: usize) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(18)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        format!("Player {}", fallback_slot + 1)
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_code_validation_accepts_clean_codes() {
        assert_eq!(normalize_room_code("alpha-1"), Some("ALPHA-1".to_string()));
        assert_eq!(normalize_room_code("ab"), None);
        assert_eq!(normalize_room_code("../etc"), None);
        assert_eq!(normalize_room_code("a".repeat(25).as_str()), None);
    }

    #[test]
    fn player_name_sanitization_strips_controls_and_truncates() {
        assert_eq!(sanitize_player_name("  Alice\n  ", 0), "Alice");
        assert_eq!(sanitize_player_name("   ", 2), "Player 3");
        assert_eq!(
            sanitize_player_name("VeryLongPlayerName12345", 0).chars().count(),
            18
        );
    }

    #[test]
    fn client_message_round_trips_with_camel_case_fields() {
        for (layout, wire) in [
            (BoardLayout::HoneycombGrid, "\"HONEYCOMB_GRID\""),
            (BoardLayout::ChaosScatter, "\"CHAOS_SCATTER\""),
            (BoardLayout::Constellations, "\"CONSTELLATIONS\""),
        ] {
            let msg = ClientMessage::StartMatch {
                max_number: 50,
                round_duration_ms: 20_000,
                layout,
                rule_mode: RuleMode::Arcade,
                board_seed: 12345,
                team_mode: true,
                handicap_points: Some(10),
            };
            let json = serde_json::to_string(&msg).expect("serialize");
            assert!(json.contains(wire));
            assert!(json.contains("\"teamMode\":true"));
            assert!(json.contains("\"handicapPoints\":10"));
            let parsed: ClientMessage = serde_json::from_str(&json).expect("deserialize");
            assert_eq!(parsed, msg);
        }
        for extra in [
            ClientMessage::SetTeamMode { team_mode: true },
            ClientMessage::SetTeam { team: 1 },
            ClientMessage::SetHandicapPoints { points: 10 },
            ClientMessage::SetPlayerLateStart {
                player_id: 2,
                late_start: true,
            },
            ClientMessage::SetTeamLateStart { team: Some(0) },
        ] {
            let json = serde_json::to_string(&extra).expect("serialize");
            let parsed: ClientMessage = serde_json::from_str(&json).expect("deserialize");
            assert_eq!(parsed, extra);
        }
    }

    #[test]
    fn match_params_enforce_bounds() {
        assert!(is_valid_match_params(100, 15_000));
        assert!(!is_valid_match_params(0, 15_000));
        assert!(!is_valid_match_params(5000, 15_000));
        assert!(!is_valid_match_params(50, 500));
    }
}
