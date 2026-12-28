/* Main application controller: state machine, monotonic timer, online rooms, overlays & shortcuts */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});
  const { BoardGenerator, Engine, Storage, Audio, Online } = NJ;

  const TIMEOUT_REVEAL_MS = 1200;
  const HANDOFF_BEAT_MS = 600;
  const PRESET_TIMERS = [5, 10, 15, 30];

  const LAYOUT_SUBTITLES = {
    SCATTERED_FIELD: 'Uses the full rectangular viewport with generous non-overlapping spacing.',
    SHUFFLED_GRID: 'Crisp Schulte-table-style matrix with tactile buttons and keyboard focus.',
    HONEYCOMB_GRID: 'Staggered hexagonal cells that challenge horizontal and diagonal eye tracking.',
    CONSTELLATIONS: 'Grouped number islands linked like constellations with open lanes between pockets.',
    CHAOS_SCATTER: 'Scattered positions with tilted angles and varied sizes for maximum challenge.',
    CLASSIC_CIRCLE: 'Optional preset matching the exact coordinates of the 1–100 circle sheet.'
  };

  const LAYOUT_LABELS = {
    SCATTERED_FIELD: 'Scattered Field',
    SHUFFLED_GRID: 'Shuffled Grid',
    HONEYCOMB_GRID: 'Honeycomb Grid',
    CONSTELLATIONS: 'Number Islands',
    CHAOS_SCATTER: 'Chaos Jumble',
    CLASSIC_CIRCLE: 'Classic Circle'
  };

  function el(id) {
    return document.getElementById(id);
  }

  function isEffectiveDark(themeMode) {
    if (themeMode === 'DARK') return true;
    if (themeMode === 'LIGHT') return false;
    return Boolean(root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function applyTheme(themeMode) {
    const html = document.documentElement;
    if (themeMode === 'LIGHT') html.setAttribute('data-theme', 'light');
    else if (themeMode === 'DARK') html.setAttribute('data-theme', 'dark');
    else if (themeMode === 'SAATHVIKA') html.setAttribute('data-theme', 'saathvika');
    else if (themeMode === 'GOLDEN') html.setAttribute('data-theme', 'golden');
    else html.removeAttribute('data-theme');
  }

  function clampTimerSeconds(raw) {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) return 15;
    return Math.max(1, Math.min(300, n));
  }

  function init() {
    let settings = Storage.loadSettings();
    applyTheme(settings.themeMode);
    Audio.setPreferences(settings.soundEnabled, settings.hapticsEnabled);

    // Parse optional challenge or room URL parameters strictly
    const params = new URLSearchParams(root.location.search);
    let initialSeed = '';
    let initialRoomCode = '';
    if (params.has('seed')) initialSeed = params.get('seed').slice(0, 32);
    if (params.has('timer')) {
      const t = Math.round(Number(params.get('timer')));
      if (Number.isFinite(t) && t >= 1 && t <= 300) settings.timerSeconds = t;
    }
    if (params.has('max')) {
      const m = Number(params.get('max'));
      if (m === 30 || m === 50 || m === 100) settings.maxNumber = m;
    }
    if (params.has('layout')) {
      const l = params.get('layout');
      if (Object.prototype.hasOwnProperty.call(LAYOUT_LABELS, l)) {
        settings.layout = l;
      }
    }
    if (params.has('rule')) {
      const r = params.get('rule');
      if (r === 'FOCUS' || r === 'ARCADE') settings.ruleMode = r;
    }
    if (params.has('mode')) {
      const gm = params.get('mode');
      if (gm === 'SOLO' || gm === 'PASS_AND_PLAY' || gm === 'ONLINE') settings.mode = gm;
    }
    if (params.has('room')) {
      const rc = Online.normalizeRoomCode(params.get('room'));
      if (rc) {
        initialRoomCode = rc;
        settings.mode = 'ONLINE';
      }
    }

    // DOM References
    const screens = {
      HOME: el('screen-home'),
      GAME: el('screen-game'),
      RESULTS: el('screen-results')
    };

    const seedInput = el('seed-input');
    const passCountWrap = el('pass-count-wrap');
    const p1Label = el('player1-label');
    const p1Input = el('player1-input');
    const p2Field = el('player2-field');
    const p2Input = el('player2-input');
    const p3Field = el('player3-field');
    const p3Input = el('player3-input');
    const p4Field = el('player4-field');
    const p4Input = el('player4-input');
    const onlineRoomWrap = el('online-room-wrap');
    const onlineCreateBox = el('online-create-box');
    const onlineCreateSizeGroup = el('online-create-size-group');
    const createHandicapInput = el('create-handicap-input');
    const onlineCreateLateTeamGroup = el('online-create-late-team-group');
    const onlineCreateHelper = el('online-create-helper');
    const onlineJoinBox = el('online-join-box');
    const matchSettingsWrap = el('match-settings-wrap');
    const timerGroup = el('timer-group');
    const rangeGroup = el('range-group');
    const ruleGroupLabel = el('rule-group-label');
    const chipRuleFocus = el('chip-rule-focus');
    const chipRuleArcade = el('chip-rule-arcade');
    const ruleSubtitle = el('rule-subtitle');
    const roomCodeInput = el('room-code-input');
    const customTimerInput = el('custom-timer-input');
    const customTimerChip = customTimerInput.closest('.custom-timer-chip');
    const btnStartLabel = el('btn-start-label');
    const layoutSubtitle = el('layout-subtitle');
    const bestBanner = el('best-banner');
    const bestFoundText = el('best-found-text');
    const bestMetaText = el('best-meta-text');

    const targetLabel = el('target-label');
    const targetPill = el('target-pill');
    const hudScores = el('hud-scores');
    const timerFill = el('timer-fill');
    const timerText = el('timer-text');
    const penaltyBadge = el('penalty-badge');
    const btnPause = el('btn-pause');
    const btnZoomReset = el('btn-zoom-reset');
    const zoomHint = el('zoom-hint');

    const boardStage = el('board-stage');
    const canvasWrap = el('canvas-wrap');
    const gameCanvas = el('game-canvas');
    const gridBoard = el('grid-board');
    const handicapCurtain = el('handicap-curtain');
    const handicapCurtainTitle = el('handicap-curtain-title');
    const handicapCurtainBody = el('handicap-curtain-body');
    const handicapProgressFill = el('handicap-progress-fill');
    const handicapCurtainSub = el('handicap-curtain-sub');

    const overlayHandoff = el('overlay-handoff');
    const handoffCard = el('handoff-card');
    const handoffKicker = el('handoff-kicker');
    const handoffTitle = el('handoff-title');

    const overlayPause = el('overlay-pause');
    const pauseRemainingText = el('pause-remaining-text');

    const overlayArcadeLevel = el('overlay-arcade-level');
    const arcadeLevelKicker = el('arcade-level-kicker');
    const arcadeLevelTitle = el('arcade-level-title');
    const arcadeLevelBody = el('arcade-level-body');
    const arcadeLevelBonus = el('arcade-level-bonus');
    const btnArcadeNext = el('btn-arcade-next');

    const overlayOnlineLobby = el('overlay-online-lobby');
    const lobbyTitle = el('lobby-title');
    const lobbyNameInput = el('lobby-name-input');
    const lobbyFormatWrap = el('lobby-format-wrap');
    const lobbySizeWrap = el('lobby-size-wrap');
    const lobbyHandicapWrap = el('lobby-handicap-wrap');
    const lobbyHandicapInput = el('lobby-handicap-input');
    const lobbyHandicapTeamWrap = el('lobby-handicap-team-wrap');
    const lobbyHandicapHelper = el('lobby-handicap-helper');
    const lobbyConfigSummary = el('lobby-config-summary');
    const lobbyPlayersLabel = el('lobby-players-label');
    const lobbyPlayersList = el('lobby-players-list');
    const lobbyStatusBanner = el('lobby-status-banner');
    const lobbyBtnReady = el('lobby-btn-ready');
    const lobbyBtnStart = el('lobby-btn-start');
    const lobbyBtnSettings = el('lobby-btn-settings');

    const btnPlayNew = el('btn-play-new');
    const btnRematch = el('btn-rematch');
    const btnResultsLobby = el('btn-results-lobby');
    const btnResultsBackLabel = el('btn-results-back-label');
    const btnResultsHomeLabel = el('btn-results-home-label');
    const resultsWaitingNote = el('results-waiting-note');

    const modalThemes = el('modal-themes');
    const modalHowto = el('modal-howto');
    const toastEl = el('toast');
    const confettiCanvas = el('confetti-canvas');

    // Active session state
    let activeScreen = 'HOME';
    let lastAspectRatio = 0.72;
    let rafTimerId = null;
    let transitionTimeoutId = null;
    let toastTimeoutId = null;
    let nameSyncTimeoutId = null;
    let handicapSyncTimeoutId = null;
    let stopConfetti = () => {};

    let onlineAction = initialRoomCode ? 'JOIN' : 'CREATE';
    let createRoomSize = 4;
    let createTeamMode = false;
    let createHandicapPoints = 0;
    let createLateTeam = null;
    let arcadeRun = null;

    let online = {
      connected: false,
      intentionalLeave: false,
      lobbyMinimized: false,
      pendingCreateSize: 0,
      pendingCreateTeamMode: false,
      pendingCreateHandicap: 0,
      pendingCreateLateTeam: null,
      roomCode: '',
      myPlayerId: 0,
      mySlot: 0,
      hostId: 0,
      maxPlayers: 4,
      teamMode: false,
      handicapPoints: 0,
      lateTeam: null,
      wasLocked: false,
      phase: 'LOBBY',
      players: [],
      lockoutUntil: 0
    };

    let game = {
      config: null,
      phase: 'READY', // READY | PLAYING | PAUSED | TIMEOUT_REVEAL | TURN_TRANSITION | TURN_HANDOFF | COMPLETED
      pausedByUser: false,
      nodes: [],
      targetQueue: [],
      targetNumber: null,
      activeIndex: 0,
      p1: Engine.createEmptyStats('Player 1', 0),
      players: [],
      findRecords: [],
      completedCount: 0,
      remainingMs: 15000,
      deadlineMs: 0,
      lastTickSec: -1
    };

    const canvasRenderer = NJ.createCanvasRenderer(gameCanvas, {
      onNodeTap: handleNodeTap,
      onAspectRatio: (ratio) => {
        if (ratio > 0.25 && ratio < 4) lastAspectRatio = ratio;
      },
      onZoomChange: (isZoomed) => {
        btnZoomReset.hidden = !isZoomed || !game.config || game.config.layout === 'SHUFFLED_GRID';
      },
      onFirstZoom: () => {
        zoomHint.classList.add('zoom-hint--hidden');
      }
    });

    const gridRenderer = NJ.createGridRenderer(gridBoard, handleNodeTap);

    const onlineClient = Online.createOnlineClient({
      onOpen: (roomCode) => {
        online.intentionalLeave = false;
        online.roomCode = roomCode;
        roomCodeInput.value = roomCode;
        lobbyNameInput.value = p1Input.value.trim() || settings.player1Name;
      },
      onMessage: handleOnlineMessage,
      onClose: () => {
        const wasConnected = online.connected;
        const intentional = online.intentionalLeave;
        resetOnlineState();
        overlayOnlineLobby.hidden = true;
        syncHomeUI();
        if (wasConnected && !intentional) {
          showToast('Disconnected from room.');
          if (activeScreen !== 'HOME' && game.config && game.config.mode === 'ONLINE') {
            quitToHome();
          }
        }
      },
      onError: (msg) => {
        showToast(msg);
      }
    });

    function resetOnlineState() {
      online = {
        connected: false,
        intentionalLeave: false,
        lobbyMinimized: false,
        pendingCreateSize: 0,
        pendingCreateTeamMode: false,
        pendingCreateHandicap: 0,
        pendingCreateLateTeam: null,
        roomCode: '',
        myPlayerId: 0,
        mySlot: 0,
        hostId: 0,
        maxPlayers: 4,
        teamMode: false,
        handicapPoints: 0,
        lateTeam: null,
        wasLocked: false,
        phase: 'LOBBY',
        players: [],
        lockoutUntil: 0
      };
    }

    function isOnlineHost() {
      return online.connected && online.myPlayerId !== 0 && online.myPlayerId === online.hostId;
    }

    function isLocalHandicapLocked() {
      if (!game.config || game.config.mode !== 'ONLINE') return false;
      if ((game.config.handicapPoints || 0) <= 0) return false;
      const me = online.players.find((p) => p.id === online.myPlayerId);
      return Boolean(me && me.lateStart && !me.unlocked);
    }

    function syncHandicapCurtain() {
      const activeGame = game.config && game.config.mode === 'ONLINE' && game.phase !== 'COMPLETED' && activeScreen === 'GAME';
      const locked = Boolean(activeGame && isLocalHandicapLocked());
      boardStage.classList.toggle('board-stage--blurred', locked);
      handicapCurtain.hidden = !locked;
      if (!activeGame) {
        online.wasLocked = false;
        return;
      }
      if (locked) {
        const hp = game.config.handicapPoints || online.handicapPoints || 0;
        const isTeam = Boolean(game.config.teamMode || online.teamMode);
        const progress = Math.min(hp, Engine.getHandicapProgress(online.players, isTeam));
        const pct = hp > 0 ? Math.min(100, Math.round((progress / hp) * 100)) : 0;
        const whoLabel = isTeam ? 'the other team scores' : 'opponents score';
        handicapCurtainTitle.textContent = 'Handicap Wait';
        handicapCurtainBody.textContent = `Your board unlocks once ${whoLabel} ${hp} pts.`;
        handicapProgressFill.style.width = `${pct}%`;
        handicapCurtainSub.textContent = `Current progress: ${progress} / ${hp} pts`;
        online.wasLocked = true;
        return;
      }
      if (online.wasLocked) {
        online.wasLocked = false;
        Audio.playCorrect(3);
        updateTargetVisual(true);
        showToast("Handicap reached — You're in!");
      }
    }

    function clampHandicapPoints(raw) {
      const n = Math.round(Number(raw));
      if (!Number.isFinite(n) || n < 0) return 0;
      return Math.min(999, n);
    }

    function currentDisplayName() {
      return p1Input.value.trim() || settings.player1Name || 'Player 1';
    }

    function formatSettingsSummary() {
      const range = settings.maxNumber === 30 ? '1–30' : settings.maxNumber === 50 ? '1–50' : '1–100';
      const layoutName = LAYOUT_LABELS[settings.layout] || settings.layout;
      const ruleName = settings.ruleMode === 'ARCADE' ? 'Arcade (-2s lock)' : 'Focus';
      const modeTag = online.connected && online.teamMode ? 'Teams · ' : '';
      const handicapTag = online.connected && online.handicapPoints > 0 ? ` · Late +${online.handicapPoints} pts` : '';
      return `${modeTag}${range} · ${settings.timerSeconds}s/num · ${layoutName} · ${ruleName}${handicapTag}`;
    }

    function showToast(msg) {
      toastEl.textContent = msg;
      toastEl.hidden = false;
      if (toastTimeoutId) root.clearTimeout(toastTimeoutId);
      toastTimeoutId = root.setTimeout(() => {
        toastEl.hidden = true;
      }, 2200);
    }

    function showScreen(name) {
      activeScreen = name;
      Object.keys(screens).forEach((k) => {
        screens[k].hidden = k !== name;
      });
      if (name !== 'RESULTS') {
        stopConfetti();
        stopConfetti = () => {};
      }
    }

    function syncHomeUI() {
      document.querySelectorAll('[data-setting]').forEach((btn) => {
        const key = btn.dataset.setting;
        const val = btn.dataset.value;
        const active = String(settings[key]) === val;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });

      if (document.activeElement !== customTimerInput) {
        customTimerInput.value = String(settings.timerSeconds);
      }
      customTimerChip.classList.toggle('custom-timer-chip--active', !PRESET_TIMERS.includes(settings.timerSeconds));

      const isPassAndPlay = settings.mode === 'PASS_AND_PLAY';
      const isOnline = settings.mode === 'ONLINE';
      const isOnlineJoin = isOnline && onlineAction === 'JOIN';
      const isSoloArcade = settings.mode === 'SOLO' && settings.ruleMode === 'ARCADE';

      const passCount = settings.passAndPlayCount || 2;
      passCountWrap.hidden = !isPassAndPlay;
      p1Label.textContent = isPassAndPlay ? 'Player 1 (Indigo Circle)' : 'Your Name';
      p1Label.classList.toggle('label-slot', isPassAndPlay);
      p1Label.style.setProperty('--slot-color', 'var(--slot-0)');
      p2Field.hidden = !isPassAndPlay;
      p3Field.hidden = !isPassAndPlay || passCount < 3;
      p4Field.hidden = !isPassAndPlay || passCount < 4;
      document.querySelectorAll('[data-pass-count]').forEach((btn) => {
        const active = Number(btn.dataset.passCount) === passCount;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      onlineRoomWrap.hidden = !isOnline;
      onlineCreateBox.hidden = !isOnline || isOnlineJoin;
      onlineCreateSizeGroup.hidden = false;
      onlineCreateLateTeamGroup.hidden = !createTeamMode || createHandicapPoints === 0;
      if (document.activeElement !== createHandicapInput) {
        createHandicapInput.value = String(createHandicapPoints);
      }
      if (createTeamMode) {
        onlineCreateHelper.textContent = createHandicapPoints > 0
          ? `Supports 2v2, 2v1, or 3v1 teams with a +${createHandicapPoints} pt late-start handicap.`
          : 'Supports 2v2, 2v1, or 3v1 teams. Set team sides in the lobby.';
      } else {
        onlineCreateHelper.textContent = createHandicapPoints > 0
          ? `In the waiting room, tap "Start Late" on any player to wait until opponents score ${createHandicapPoints} pts.`
          : 'Creates a waiting room and generates a shareable room code.';
      }
      onlineJoinBox.hidden = !isOnline || !isOnlineJoin;
      matchSettingsWrap.hidden = isOnlineJoin;
      timerGroup.hidden = isSoloArcade;
      rangeGroup.hidden = isSoloArcade;

      if (settings.mode === 'SOLO') {
        ruleGroupLabel.textContent = 'Solo Mode';
        chipRuleFocus.textContent = 'Focus (Single Board)';
        chipRuleArcade.textContent = 'Arcade (6 Levels)';
        ruleSubtitle.hidden = false;
        ruleSubtitle.textContent = isSoloArcade
          ? '6 escalating levels: 1–20 (14s) → 1–100 (6s), 3 lives, and -2s/-3s mis-tap penalties.'
          : 'Relaxed single board with your chosen timer and number range.';
      } else {
        ruleGroupLabel.textContent = 'Mis-tap Rule';
        chipRuleFocus.textContent = 'Focus (no penalty)';
        chipRuleArcade.textContent = isOnline ? 'Arcade (-2s cooldown)' : 'Arcade (-2s penalty)';
        ruleSubtitle.hidden = true;
      }

      document.querySelectorAll('[data-online-action]').forEach((btn) => {
        const active = btn.dataset.onlineAction === onlineAction;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('[data-create-team]').forEach((btn) => {
        const active = (btn.dataset.createTeam === 'true') === createTeamMode;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('[data-create-size]').forEach((btn) => {
        const active = Number(btn.dataset.createSize) === createRoomSize;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('[data-create-handicap]').forEach((btn) => {
        const active = Number(btn.dataset.createHandicap) === createHandicapPoints;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('[data-create-late-team]').forEach((btn) => {
        const raw = btn.dataset.createLateTeam;
        const val = raw === '' ? null : Number(raw);
        const active = createLateTeam === val;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });

      if (document.activeElement !== p1Input) p1Input.value = settings.player1Name;
      if (document.activeElement !== p2Input) p2Input.value = settings.player2Name;
      if (document.activeElement !== p3Input) p3Input.value = settings.player3Name;
      if (document.activeElement !== p4Input) p4Input.value = settings.player4Name;
      if (initialSeed && !seedInput.value) seedInput.value = initialSeed;
      if (initialRoomCode && !roomCodeInput.value) {
        roomCodeInput.value = initialRoomCode;
        initialRoomCode = '';
      }
      layoutSubtitle.textContent = LAYOUT_SUBTITLES[settings.layout] || '';

      if (isOnline) {
        btnStartLabel.textContent = online.connected
          ? `RETURN TO WAITING ROOM (${online.roomCode})`
          : (isOnlineJoin ? 'JOIN ROOM' : 'CREATE ONLINE ROOM');
      } else if (isSoloArcade) {
        btnStartLabel.textContent = 'START ARCADE (LEVEL 1)';
      } else {
        btnStartLabel.textContent = 'START GAME';
      }

      const soundBtn = el('btn-sound');
      const soundGameBtn = el('btn-sound-game');
      const hapticsBtn = el('btn-haptics');
      const themeBtn = el('btn-theme');
      const themeGameBtn = el('btn-theme-game');
      const themePickerBtn = el('btn-theme-picker');
      const themePickerGameBtn = el('btn-theme-picker-game');
      const darkActive = isEffectiveDark(settings.themeMode);
      const saathvikaActive = settings.themeMode === 'SAATHVIKA';
      const goldenActive = settings.themeMode === 'GOLDEN';
      const customThemeActive = saathvikaActive || goldenActive;
      const pickerLabel = saathvikaActive ? 'Theme: Saathvika' : (goldenActive ? 'Theme: Golden' : 'Theme: Default');

      [soundBtn, soundGameBtn].forEach((btn) => {
        btn.classList.toggle('icon-btn--muted', !settings.soundEnabled);
        btn.title = settings.soundEnabled ? 'Sound On' : 'Sound Off';
        btn.setAttribute('aria-pressed', String(settings.soundEnabled));
      });
      hapticsBtn.classList.toggle('icon-btn--muted', !settings.hapticsEnabled);
      hapticsBtn.title = settings.hapticsEnabled ? 'Haptics On' : 'Haptics Off';
      hapticsBtn.setAttribute('aria-pressed', String(settings.hapticsEnabled));

      [themeBtn, themeGameBtn].forEach((btn) => {
        btn.hidden = customThemeActive;
        btn.title = darkActive ? 'Switch to Light Mode' : 'Switch to Dark Mode';
        btn.setAttribute('aria-label', btn.title);
        btn.setAttribute('aria-pressed', String(darkActive));
      });
      [themePickerBtn, themePickerGameBtn].forEach((btn) => {
        btn.classList.toggle('icon-btn--saathvika-active', saathvikaActive);
        btn.classList.toggle('icon-btn--golden-active', goldenActive);
        btn.title = pickerLabel;
        btn.setAttribute('aria-label', pickerLabel);
      });
      const activeChoice = saathvikaActive ? 'SAATHVIKA' : (goldenActive ? 'GOLDEN' : (darkActive ? '' : 'LIGHT'));
      document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        const isCurrent = btn.dataset.themeChoice === activeChoice;
        btn.classList.toggle('theme-option--active', isCurrent);
        btn.setAttribute('aria-pressed', String(isCurrent));
        const badge = btn.querySelector('.theme-option__badge');
        if (badge) badge.hidden = !isCurrent;
      });
      el('theme-icon-sun').hidden = !darkActive;
      el('theme-icon-moon').hidden = darkActive;
      el('theme-game-icon-sun').hidden = !darkActive;
      el('theme-game-icon-moon').hidden = darkActive;

      el('sound-icon-on').hidden = !settings.soundEnabled;
      el('sound-icon-off').hidden = settings.soundEnabled;
      el('sound-game-icon-on').hidden = !settings.soundEnabled;
      el('sound-game-icon-off').hidden = settings.soundEnabled;

      if (isSoloArcade && settings.bestArcadeLevel > 0) {
        bestBanner.hidden = false;
        bestFoundText.textContent = `Best Arcade: Level ${settings.bestArcadeLevel}/${Engine.ARCADE_LEVELS.length}`;
        bestMetaText.textContent = `${settings.bestArcadeScore} pts · Streak ${settings.bestStreakSolo}`;
      } else if (settings.mode === 'SOLO' && !isSoloArcade && settings.bestFoundSolo > 0) {
        bestBanner.hidden = false;
        bestFoundText.textContent = `Best Found: ${settings.bestFoundSolo}`;
        const avgPart = settings.bestAvgFindMsSolo > 0
          ? ` · Avg ${Engine.formatSeconds(settings.bestAvgFindMsSolo)}`
          : '';
        bestMetaText.textContent = `Streak ${settings.bestStreakSolo}${avgPart}`;
      } else {
        bestBanner.hidden = true;
      }

      if (online.connected && !overlayOnlineLobby.hidden) {
        lobbyConfigSummary.textContent = formatSettingsSummary();
      }
    }

    function buildLobbyPlayerRow(p, colorSlot, useShape) {
      const row = document.createElement('div');
      row.className = 'lobby-player-row';
      const left = document.createElement('div');
      left.className = 'lobby-player-left';

      const marker = useShape
        ? createSlotShapeSvg(colorSlot, 'slot-shape')
        : document.createElement('span');
      if (!useShape) marker.className = 'player-dot';
      marker.style.setProperty('--slot-color', `var(--slot-${colorSlot % 4})`);

      const nameEl = document.createElement('span');
      nameEl.className = 'lobby-player-name';
      nameEl.textContent = p.name;

      left.appendChild(marker);
      left.appendChild(nameEl);

      const badges = document.createElement('div');
      badges.className = 'lobby-badges';
      const hp = online.handicapPoints || 0;
      if (isOnlineHost() && !online.teamMode && hp > 0) {
        const lateBtn = document.createElement('button');
        lateBtn.type = 'button';
        lateBtn.className = `btn btn--outline btn--xs lobby-late-btn ${p.lateStart ? 'lobby-late-btn--active' : ''}`;
        lateBtn.textContent = p.lateStart ? `Late +${hp}` : 'Start Late';
        lateBtn.addEventListener('click', () => {
          onlineClient.send({
            type: 'SetPlayerLateStart',
            playerId: p.id,
            lateStart: !p.lateStart
          });
        });
        badges.appendChild(lateBtn);
      } else if (hp > 0 && p.lateStart) {
        const lateTag = document.createElement('span');
        lateTag.className = 'mini-tag mini-tag--late';
        lateTag.textContent = `Late +${hp}`;
        badges.appendChild(lateTag);
      }
      if (p.id === online.myPlayerId) {
        const youTag = document.createElement('span');
        youTag.className = 'mini-tag';
        youTag.textContent = 'You';
        badges.appendChild(youTag);
      }
      if (p.id === online.hostId) {
        const hostTag = document.createElement('span');
        hostTag.className = 'mini-tag mini-tag--host';
        hostTag.textContent = 'Host';
        badges.appendChild(hostTag);
      }
      const statusTag = document.createElement('span');
      const isPlayerReady = p.id === online.hostId || p.ready;
      statusTag.className = `mini-tag ${isPlayerReady ? 'mini-tag--ready' : 'mini-tag--waiting'}`;
      statusTag.textContent = isPlayerReady ? 'Ready' : 'Waiting';
      badges.appendChild(statusTag);

      row.appendChild(left);
      row.appendChild(badges);
      return row;
    }

    function renderOnlineLobby() {
      const host = isOnlineHost();
      const isTeam = Boolean(online.teamMode);
      const cap = online.maxPlayers || 4;
      const hp = online.handicapPoints || 0;
      const joinedCount = online.players.length;
      const allReady = online.players.every((p) => p.id === online.hostId || p.ready);
      const readyCount = online.players.filter((p) => p.id === online.hostId || p.ready).length;
      const me = online.players.find((p) => p.id === online.myPlayerId);

      lobbyTitle.textContent = `ROOM ${online.roomCode || '—'}`;
      lobbyConfigSummary.textContent = host
        ? `Match settings: ${formatSettingsSummary()}`
        : `Waiting in room (${isTeam ? 'Teams' : 'Free-for-All'}${hp > 0 ? ` · Late +${hp} pts` : ''}) — host will start once ready.`;
      lobbyPlayersLabel.textContent = isTeam
        ? `Teams (${joinedCount} / ${cap} joined)`
        : `Players Joined (${joinedCount} / ${cap})`;

      lobbyFormatWrap.hidden = !host;
      document.querySelectorAll('[data-lobby-team]').forEach((btn) => {
        const active = (btn.dataset.lobbyTeam === 'true') === isTeam;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });

      lobbySizeWrap.hidden = !host;
      document.querySelectorAll('[data-room-size]').forEach((btn) => {
        const size = Number(btn.dataset.roomSize);
        btn.classList.toggle('chip--active', size === cap);
        btn.disabled = size < joinedCount;
      });

      lobbyHandicapWrap.hidden = !host;
      if (document.activeElement !== lobbyHandicapInput) {
        lobbyHandicapInput.value = String(hp);
      }
      document.querySelectorAll('[data-handicap-pts]').forEach((btn) => {
        const pts = Number(btn.dataset.handicapPts);
        const active = pts === hp;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      lobbyHandicapTeamWrap.hidden = !isTeam || hp === 0;
      document.querySelectorAll('[data-late-team]').forEach((btn) => {
        const raw = btn.dataset.lateTeam;
        const targetTeam = raw === '' ? null : Number(raw);
        const active = online.lateTeam === targetTeam;
        btn.classList.toggle('chip--active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      if (!isTeam && hp > 0) {
        lobbyHandicapHelper.hidden = false;
        lobbyHandicapHelper.textContent = `Tap "Start Late" on any player below to wait until opponents score ${hp} pts.`;
      } else {
        lobbyHandicapHelper.hidden = true;
      }

      lobbyPlayersList.innerHTML = '';
      const t0Count = online.players.filter((p) => (p.team || 0) === 0).length;
      const t1Count = online.players.filter((p) => (p.team || 0) === 1).length;
      const hasBothTeams = !isTeam || (t0Count >= 1 && t1Count >= 1);

      if (isTeam) {
        const teamGrid = document.createElement('div');
        teamGrid.className = 'team-lobby-grid';
        [0, 1].forEach((teamIdx) => {
          const members = online.players.filter((p) => (p.team || 0) === teamIdx);
          const card = document.createElement('div');
          card.className = 'team-lobby-card';
          card.style.setProperty('--slot-color', `var(--slot-${teamIdx})`);

          const head = document.createElement('div');
          head.className = 'team-lobby-card__head';
          const title = document.createElement('span');
          title.className = 'team-lobby-card__title';
          title.appendChild(createSlotShapeSvg(teamIdx, 'slot-shape'));
          title.appendChild(document.createTextNode(`${Engine.teamName(teamIdx)} (${members.length})`));
          if (hp > 0 && online.lateTeam === teamIdx) {
            const lateBadge = document.createElement('span');
            lateBadge.className = 'mini-tag mini-tag--late';
            lateBadge.textContent = `Late +${hp}`;
            title.appendChild(lateBadge);
          }
          head.appendChild(title);

          if (me && (me.team || 0) !== teamIdx) {
            const joinBtn = document.createElement('button');
            joinBtn.type = 'button';
            joinBtn.className = 'btn btn--outline btn--xs';
            joinBtn.textContent = members.length >= 3 ? 'Full' : 'Join';
            joinBtn.disabled = members.length >= 3;
            joinBtn.addEventListener('click', () => {
              onlineClient.send({ type: 'SetTeam', team: teamIdx });
            });
            head.appendChild(joinBtn);
          }
          card.appendChild(head);

          if (members.length) {
            members.forEach((member) => {
              card.appendChild(buildLobbyPlayerRow(member, teamIdx, true));
            });
          } else {
            const empty = document.createElement('div');
            empty.className = 'lobby-player-row lobby-player-row--empty';
            empty.textContent = 'Needs at least 1 player…';
            card.appendChild(empty);
          }
          teamGrid.appendChild(card);
        });
        lobbyPlayersList.appendChild(teamGrid);
      } else {
        for (let i = 0; i < cap; i++) {
          const p = online.players[i];
          if (!p) {
            const row = document.createElement('div');
            row.className = 'lobby-player-row lobby-player-row--empty';
            row.textContent = `Slot ${i + 1} — Waiting for player to join…`;
            lobbyPlayersList.appendChild(row);
          } else {
            lobbyPlayersList.appendChild(buildLobbyPlayerRow(p, p.slot, false));
          }
        }
      }

      const handicapNeedPick = hp > 0 && !online.players.some((p) => p.lateStart);
      const handicapNeedStarter = hp > 0 && !online.players.some((p) => !p.lateStart);
      const handicapTooHigh = hp > 0 && hp >= settings.maxNumber;
      const canStart = joinedCount >= 2 && hasBothTeams && allReady && !handicapNeedPick && !handicapNeedStarter && !handicapTooHigh;
      lobbyStatusBanner.classList.toggle('lobby-status--ready', canStart);

      if (joinedCount < 2) {
        lobbyStatusBanner.textContent = `Waiting for players to join (${joinedCount}/${cap})…`;
      } else if (!hasBothTeams) {
        lobbyStatusBanner.textContent = 'Both Team Indigo and Team Rose need at least 1 player.';
      } else if (handicapTooHigh) {
        lobbyStatusBanner.textContent = `Handicap (${hp} pts) must be less than board max (${settings.maxNumber}).`;
      } else if (handicapNeedPick) {
        lobbyStatusBanner.textContent = isTeam
          ? `Pick which team starts late (+${hp} pts), or set Handicap to Off.`
          : `Select who starts late (+${hp} pts), or set Handicap to Off.`;
      } else if (handicapNeedStarter) {
        lobbyStatusBanner.textContent = 'At least one player or team must start unlocked at 0.';
      } else if (!allReady) {
        lobbyStatusBanner.textContent = `Waiting for everyone to mark Ready (${readyCount}/${joinedCount})…`;
      } else if (isTeam) {
        const splitLabel = `${t0Count} vs ${t1Count}`;
        const hcpSuffix = hp > 0 ? ` · Late +${hp} pts` : '';
        lobbyStatusBanner.textContent = `Teams (${splitLabel}${hcpSuffix}) & ready!`;
      } else if (joinedCount < cap) {
        lobbyStatusBanner.textContent = `${joinedCount} players ready${hp > 0 ? ` (Late +${hp} pts)` : ''} — wait for more or start now!`;
      } else {
        lobbyStatusBanner.textContent = `All ${joinedCount} players joined & ready${hp > 0 ? ` (Late +${hp} pts)` : ''}!`;
      }

      lobbyBtnReady.hidden = host;
      if (me && !host) {
        lobbyBtnReady.textContent = me.ready ? 'Cancel Ready' : "I'm Ready";
        lobbyBtnReady.classList.toggle('btn--primary', !me.ready);
        lobbyBtnReady.classList.toggle('btn--outline', me.ready);
      }

      lobbyBtnStart.hidden = !host;
      lobbyBtnStart.disabled = !canStart;
      lobbyBtnStart.textContent = isTeam
        ? (joinedCount < 2
          ? `Waiting for Players (${joinedCount}/${cap})…`
          : (!hasBothTeams
            ? 'Need 1+ Per Team…'
            : (!canStart
              ? 'Waiting for Ready / Setup…'
              : `Start ${t0Count}v${t1Count}${hp > 0 ? ` (+${hp})` : ''} Match`)))
        : (joinedCount < 2
          ? 'Waiting for Players…'
          : (!canStart
            ? 'Waiting for Ready / Setup…'
            : `Start Match (${joinedCount} Players${hp > 0 ? ` · +${hp}` : ''})`));
      lobbyBtnSettings.hidden = !host;
    }

    function joinOrOpenOnlineLobby() {
      Audio.unlock();
      settings.player1Name = currentDisplayName();
      Storage.saveSettings(settings);

      if (online.connected) {
        online.lobbyMinimized = false;
        renderOnlineLobby();
        overlayOnlineLobby.hidden = false;
        syncHomeUI();
        return;
      }

      if (onlineAction === 'CREATE') {
        const code = Online.randomRoomCode();
        online.pendingCreateTeamMode = createTeamMode;
        online.pendingCreateSize = createRoomSize;
        online.pendingCreateHandicap = createHandicapPoints;
        online.pendingCreateLateTeam = createTeamMode && createHandicapPoints > 0 ? createLateTeam : null;
        onlineClient.connect(code, settings.player1Name, 'create');
        return;
      }

      const code = Online.normalizeRoomCode(roomCodeInput.value);
      if (!code) {
        showToast('Enter a valid room code (3–24 letters, numbers, - or _).');
        roomCodeInput.focus();
        return;
      }
      online.pendingCreateTeamMode = false;
      online.pendingCreateSize = 0;
      online.pendingCreateHandicap = 0;
      online.pendingCreateLateTeam = null;
      onlineClient.connect(code, settings.player1Name, 'join');
    }

    function leaveOnlineRoom() {
      cancelTimers();
      online.intentionalLeave = true;
      onlineClient.disconnect();
      resetOnlineState();
      game.phase = 'READY';
      syncHandicapCurtain();
      overlayOnlineLobby.hidden = true;
      syncHomeUI();
      if (activeScreen !== 'HOME') {
        showScreen('HOME');
      }
    }

    function startOnlineMatch(seedOverride) {
      if (!isOnlineHost()) return;
      const seed = seedOverride !== undefined
        ? seedOverride
        : BoardGenerator.normalizeSeed(seedInput.value.trim());

      onlineClient.send({
        type: 'StartMatch',
        maxNumber: settings.maxNumber,
        roundDurationMs: settings.timerSeconds * 1000,
        layout: settings.layout,
        ruleMode: settings.ruleMode,
        boardSeed: seed,
        teamMode: online.teamMode,
        handicapPoints: online.handicapPoints || 0
      });
    }

    function cancelTimers() {
      if (rafTimerId !== null) {
        root.cancelAnimationFrame(rafTimerId);
        rafTimerId = null;
      }
      if (transitionTimeoutId !== null) {
        root.clearTimeout(transitionTimeoutId);
        transitionTimeoutId = null;
      }
    }

    function updateTimerVisual() {
      const duration = game.config ? game.config.roundDurationMs : 15000;
      const frac = duration > 0 ? Math.max(0, Math.min(1, game.remainingMs / duration)) : 0;
      timerFill.style.transform = `scaleX(${frac})`;

      timerFill.classList.toggle('timer-fill--warn', frac <= 0.5 && frac > 0.25);
      timerFill.classList.toggle('timer-fill--danger', frac <= 0.25);
      timerText.classList.toggle('timer-text--warn', frac <= 0.5 && frac > 0.25);
      timerText.classList.toggle('timer-text--danger', frac <= 0.25);
      timerText.textContent = Engine.formatSeconds(game.remainingMs);
    }

    function createSlotShapeSvg(slot, className) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('class', className || 'slot-shape');
      svg.setAttribute('aria-hidden', 'true');
      const shape = (slot || 0) % 4;
      let node;
      if (shape === 1) {
        node = document.createElementNS(ns, 'rect');
        node.setAttribute('x', '2.2');
        node.setAttribute('y', '2.2');
        node.setAttribute('width', '11.6');
        node.setAttribute('height', '11.6');
        node.setAttribute('rx', '2');
      } else if (shape === 2) {
        node = document.createElementNS(ns, 'polygon');
        node.setAttribute('points', '8,1.5 14.8,14 1.2,14');
      } else if (shape === 3) {
        node = document.createElementNS(ns, 'polygon');
        node.setAttribute('points', '4.5,2 11.5,2 15,8 11.5,14 4.5,14 1,8');
      } else {
        node = document.createElementNS(ns, 'circle');
        node.setAttribute('cx', '8');
        node.setAttribute('cy', '8');
        node.setAttribute('r', '5.8');
      }
      node.setAttribute('fill', 'currentColor');
      node.setAttribute('fill-opacity', '0.24');
      node.setAttribute('stroke', 'currentColor');
      node.setAttribute('stroke-width', '2');
      node.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(node);
      return svg;
    }

    function updateTargetVisual(pop) {
      if (isLocalHandicapLocked()) {
        targetLabel.textContent = 'LOCKED';
        targetLabel.classList.remove('target-box__label--missed');
        targetPill.classList.remove('target-pill--missed', 'target-pill--slot');
        targetPill.style.removeProperty('--slot-color');
        targetPill.style.removeProperty('--slot-soft');
        targetPill.textContent = 'WAIT';
        return;
      }
      const isMissed = game.phase === 'TIMEOUT_REVEAL';
      const isPassTurn = Boolean(game.config && game.config.mode === 'PASS_AND_PLAY' && !isMissed && game.targetNumber !== null);
      targetLabel.textContent = isMissed ? 'MISSED' : 'FIND';
      targetLabel.classList.toggle('target-box__label--missed', isMissed);
      targetPill.classList.toggle('target-pill--missed', isMissed);
      targetPill.classList.toggle('target-pill--slot', isPassTurn);
      targetPill.textContent = '';
      if (isPassTurn) {
        const slot = (activeStats().slot || 0) % 4;
        targetPill.style.setProperty('--slot-color', `var(--slot-${slot})`);
        targetPill.style.setProperty('--slot-soft', `var(--slot-${slot}-soft)`);
        targetPill.appendChild(createSlotShapeSvg(slot, 'slot-shape slot-shape--target'));
        targetPill.appendChild(document.createTextNode(String(game.targetNumber)));
      } else {
        targetPill.style.removeProperty('--slot-color');
        targetPill.style.removeProperty('--slot-soft');
        targetPill.textContent = game.targetNumber !== null ? String(game.targetNumber) : '—';
      }
      if (pop) {
        targetPill.classList.remove('target-pill--pop');
        void targetPill.offsetWidth;
        targetPill.classList.add('target-pill--pop');
      }
    }

    function renderSlotScores(players, isHighlighted, metaText) {
      const wrap = document.createElement('div');
      wrap.className = 'mp-scores';
      players.forEach((p, idx) => {
        const chip = document.createElement('span');
        chip.className = `player-chip player-chip--online ${isHighlighted(p, idx) ? 'player-chip--you' : ''}`;
        chip.style.setProperty('--slot-color', `var(--slot-${p.slot % 4})`);
        chip.style.setProperty('--slot-soft', `var(--slot-${p.slot % 4}-soft)`);
        chip.appendChild(createSlotShapeSvg(p.slot % 4, 'slot-shape'));
        chip.appendChild(document.createTextNode(`${p.name}: ${p.foundCount}${p.locked ? ' · Wait' : ''}`));
        wrap.appendChild(chip);
      });
      hudScores.appendChild(wrap);

      const meta = document.createElement('div');
      meta.className = 'solo-meta tnum';
      meta.textContent = metaText || `${game.completedCount}/${game.nodes.length} played`;
      hudScores.appendChild(meta);
    }

    function updateScoresVisual() {
      hudScores.innerHTML = '';
      if (!game.config) return;
      if (game.config.mode === 'ONLINE') {
        if (game.config.teamMode || online.teamMode) {
          const me = online.players.find((p) => p.id === online.myPlayerId);
          const myTeam = me ? (me.team || 0) : -1;
          const teams = [0, 1].map((teamIdx) => {
            const members = online.players.filter((p) => (p.team || 0) === teamIdx);
            return {
              team: teamIdx,
              slot: teamIdx,
              name: Engine.teamName(teamIdx),
              members,
              locked: members.length > 0 && members.every((m) => m.lateStart && !m.unlocked),
              foundCount: members.reduce((sum, p) => sum + (p.foundCount || 0), 0)
            };
          });
          const myMembers = teams[myTeam] ? teams[myTeam].members : [];
          const mateSummary = myMembers.length
            ? `${myMembers.map((p) => `${p.name} ${p.foundCount}`).join(' · ')} · `
            : '';
          renderSlotScores(
            teams,
            (t) => t.team === myTeam,
            `${mateSummary}${game.completedCount}/${game.nodes.length} played`
          );
          return;
        }
        const sorted = online.players.slice().sort((a, b) => {
          if (b.foundCount !== a.foundCount) return b.foundCount - a.foundCount;
          return a.slot - b.slot;
        }).map((p) => Object.assign({}, p, { locked: Boolean(p.lateStart && !p.unlocked) }));
        renderSlotScores(sorted, (p) => p.id === online.myPlayerId);
      } else if (game.config.mode === 'PASS_AND_PLAY') {
        renderSlotScores(game.players, (_, idx) => idx === game.activeIndex);
      } else if (arcadeRun && game.config.mode === 'SOLO') {
        const lvl = Engine.getArcadeLevel(arcadeRun.level);
        const main = document.createElement('div');
        main.className = 'solo-score tnum';
        main.textContent = `L${lvl.level}/${Engine.ARCADE_LEVELS.length} · ${arcadeRun.levelFound}/${lvl.goalCount}`;
        const hearts = '♥'.repeat(arcadeRun.lives) + '♡'.repeat(Math.max(0, Engine.ARCADE_MAX_LIVES - arcadeRun.lives));
        const meta = document.createElement('div');
        meta.className = 'solo-meta tnum';
        meta.textContent = `${hearts} · ${arcadeRun.score} pts · Streak ${game.p1.streak}`;
        hudScores.appendChild(main);
        hudScores.appendChild(meta);
      } else {
        const main = document.createElement('div');
        main.className = 'solo-score tnum';
        main.textContent = `${game.p1.foundCount}/${game.nodes.length}`;
        const meta = document.createElement('div');
        meta.className = 'solo-meta tnum';
        meta.textContent = `${game.p1.name} · Streak ${game.p1.streak} · Miss ${game.p1.missedCount}`;
        hudScores.appendChild(main);
        hudScores.appendChild(meta);
      }
    }

    function syncBoardVisual(extraCanvasState) {
      if (!game.config) return;
      if (game.config.layout === 'SHUFFLED_GRID') {
        gridRenderer.syncStatuses(game.nodes, game.config.mode);
      } else {
        canvasRenderer.setState(
          Object.assign(
            {
              nodes: game.nodes,
              layout: game.config.layout,
              mode: game.config.mode,
              timeoutReveal: game.phase === 'TIMEOUT_REVEAL'
            },
            extraCanvasState || {}
          )
        );
      }
    }

    function startRoundTimer(durationMs) {
      if (rafTimerId !== null) root.cancelAnimationFrame(rafTimerId);
      game.remainingMs = durationMs;
      game.deadlineMs = performance.now() + durationMs;
      updateTimerVisual();

      function tick() {
        if (game.phase !== 'PLAYING') {
          rafTimerId = null;
          return;
        }
        const remaining = Math.max(0, game.deadlineMs - performance.now());
        game.remainingMs = remaining;
        updateTimerVisual();

        const wholeSec = Math.ceil(remaining / 1000);
        if (remaining > 0 && remaining <= 3000 && wholeSec !== game.lastTickSec) {
          game.lastTickSec = wholeSec;
          Audio.playTick();
        }

        if (remaining <= 0) {
          rafTimerId = null;
          // Online rounds are timed authoritatively by the server.
          if (!game.config || game.config.mode !== 'ONLINE') {
            handleTimeout();
          }
          return;
        }
        rafTimerId = root.requestAnimationFrame(tick);
      }

      rafTimerId = root.requestAnimationFrame(tick);
    }

    function activeStats() {
      return game.config && game.config.mode === 'PASS_AND_PLAY'
        ? game.players[game.activeIndex]
        : game.p1;
    }

    function showTurnHandoff() {
      game.phase = 'TURN_HANDOFF';
      const active = activeStats();
      const slot = (active.slot || 0) % 4;
      const slotColor = `var(--slot-${slot})`;
      handoffCard.style.setProperty('--slot-color', slotColor);
      handoffTitle.textContent = '';
      handoffTitle.appendChild(createSlotShapeSvg(slot, 'slot-shape slot-shape--modal'));
      handoffTitle.appendChild(document.createTextNode(`${active.name}'s Turn`));
      overlayHandoff.hidden = false;
      updateScoresVisual();
      updateTargetVisual(false);
    }

    function confirmTurnHandoff() {
      if (game.phase !== 'TURN_HANDOFF') return;
      Audio.unlock();
      overlayHandoff.hidden = true;
      game.phase = 'PLAYING';
      game.lastTickSec = -1;
      updateTargetVisual(true);
      startRoundTimer(game.config.roundDurationMs);
    }

    function prepareBoardUI(config) {
      showScreen('GAME');
      const isGrid = config.layout === 'SHUFFLED_GRID';
      canvasWrap.hidden = isGrid;
      gridBoard.hidden = !isGrid;
      btnZoomReset.hidden = true;
      btnPause.hidden = config.mode === 'ONLINE';
      zoomHint.classList.toggle('zoom-hint--hidden', isGrid);

      if (!isGrid) {
        canvasRenderer.resetZoom();
        canvasRenderer.resize();
      }

      const isLandscape = gridBoard.clientWidth > gridBoard.clientHeight || root.innerWidth > root.innerHeight;
      return {
        isGrid,
        nodes: BoardGenerator.buildBoard(config, lastAspectRatio, isLandscape)
      };
    }

    function renderPreparedBoard(isGrid, config) {
      if (isGrid) {
        gridRenderer.render(game.nodes, config.mode);
      } else {
        canvasRenderer.setState({
          nodes: game.nodes,
          layout: config.layout,
          mode: config.mode,
          wrongFlash: null,
          correctBurst: null,
          timeoutReveal: game.phase === 'TIMEOUT_REVEAL'
        });
        canvasRenderer.resize();
      }
    }

    function startArcadeLevel(levelNum) {
      const lvl = Engine.getArcadeLevel(levelNum);
      const levelSeed = ((arcadeRun.baseSeed + (levelNum - 1) * 7919) >>> 0) || 1;
      arcadeRun.level = lvl.level;
      arcadeRun.levelFound = 0;
      arcadeRun.levelMissed = 0;

      const config = {
        maxNumber: lvl.maxNumber,
        roundDurationMs: lvl.roundDurationMs,
        penaltyMs: lvl.penaltyMs,
        layout: arcadeRun.layout,
        mode: 'SOLO',
        ruleMode: 'ARCADE',
        player1Name: arcadeRun.playerName,
        player2Name: 'Player 2',
        boardSeed: levelSeed
      };

      const { isGrid, nodes } = prepareBoardUI(config);
      const targetQueue = BoardGenerator.buildTargetQueue(config.maxNumber, config.boardSeed);
      const firstTarget = targetQueue.shift() || null;

      game = {
        config,
        phase: firstTarget !== null ? 'PLAYING' : 'COMPLETED',
        pausedByUser: false,
        nodes,
        targetQueue,
        targetNumber: firstTarget,
        activeIndex: 0,
        p1: Engine.createEmptyStats(config.player1Name, 0),
        players: [],
        findRecords: [],
        completedCount: 0,
        remainingMs: config.roundDurationMs,
        deadlineMs: 0,
        lastTickSec: -1
      };
      game.p1.streak = arcadeRun.streak;
      game.p1.bestStreak = arcadeRun.bestStreak;

      renderPreparedBoard(isGrid, config);
      updateScoresVisual();
      updateTargetVisual(true);
      updateTimerVisual();
      if (firstTarget !== null) {
        startRoundTimer(config.roundDurationMs);
      }
    }

    function reportActivity(event, details) {
      if (typeof window === 'undefined' || !window.location) return;
      const proto = window.location.protocol;
      if (proto !== 'http:' && proto !== 'https:') return;
      if (window.location.hostname.endsWith('.github.io')) return;

      const body = JSON.stringify(Object.assign({ event }, details || {}));
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        try {
          const blob = new Blob([body], { type: 'application/json' });
          if (navigator.sendBeacon('/api/activity', blob)) return;
        } catch (_) {}
      }
      if (typeof fetch === 'function') {
        fetch('/api/activity', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true
        }).catch(() => {});
      }
    }

    function startMatch(customConfig) {
      Audio.unlock();
      cancelTimers();
      overlayHandoff.hidden = true;
      overlayPause.hidden = true;
      overlayOnlineLobby.hidden = true;
      overlayArcadeLevel.hidden = true;

      const seedRaw = seedInput.value.trim();
      const boardSeed = customConfig
        ? customConfig.boardSeed
        : BoardGenerator.normalizeSeed(seedRaw);

      const names = [
        p1Input.value.trim() || 'Player 1',
        p2Input.value.trim() || 'Player 2',
        p3Input.value.trim() || 'Player 3',
        p4Input.value.trim() || 'Player 4'
      ];
      const passCount = settings.passAndPlayCount || 2;
      const config = customConfig || {
        maxNumber: settings.maxNumber,
        roundDurationMs: settings.timerSeconds * 1000,
        layout: settings.layout,
        mode: settings.mode,
        ruleMode: settings.ruleMode,
        player1Name: names[0],
        playerNames: names.slice(0, passCount),
        boardSeed
      };

      settings.player1Name = names[0];
      settings.player2Name = names[1];
      settings.player3Name = names[2];
      settings.player4Name = names[3];
      Storage.saveSettings(settings);
      reportActivity('local_match_start', {
        name: config.player1Name,
        mode: config.mode,
        ruleMode: config.ruleMode,
        layout: config.layout,
        maxNumber: config.maxNumber,
        players: config.mode === 'PASS_AND_PLAY' ? config.playerNames : [config.player1Name]
      });

      if (config.mode === 'SOLO' && config.ruleMode === 'ARCADE') {
        arcadeRun = {
          level: 1,
          lives: Engine.ARCADE_MAX_LIVES,
          score: 0,
          totalFound: 0,
          totalMissed: 0,
          totalWrong: 0,
          bestStreak: 0,
          streak: 0,
          durationsMs: [],
          findRecords: [],
          levelFound: 0,
          levelMissed: 0,
          baseSeed: boardSeed,
          layout: config.layout,
          playerName: config.player1Name,
          wonAll: false
        };
        startArcadeLevel(1);
        return;
      }

      arcadeRun = null;
      const { isGrid, nodes } = prepareBoardUI(config);
      const targetQueue = BoardGenerator.buildTargetQueue(config.maxNumber, config.boardSeed);
      const firstTarget = targetQueue.shift() || null;

      const passPlayers = (config.playerNames || [names[0], names[1]]).map((n, idx) =>
        Engine.createEmptyStats(n, idx)
      );
      game = {
        config,
        phase: firstTarget !== null ? 'PLAYING' : 'COMPLETED',
        pausedByUser: false,
        nodes,
        targetQueue,
        targetNumber: firstTarget,
        activeIndex: 0,
        p1: Engine.createEmptyStats(config.player1Name, 0),
        players: passPlayers,
        findRecords: [],
        completedCount: 0,
        remainingMs: config.roundDurationMs,
        deadlineMs: 0,
        lastTickSec: -1
      };

      renderPreparedBoard(isGrid, config);
      updateScoresVisual();
      updateTargetVisual(true);
      updateTimerVisual();

      if (firstTarget !== null) {
        startRoundTimer(config.roundDurationMs);
      } else {
        finishMatch();
      }
    }

    function syncOnlineBoardFromSnapshot(msg) {
      cancelTimers();
      overlayHandoff.hidden = true;
      overlayPause.hidden = true;
      overlayOnlineLobby.hidden = true;
      online.lockoutUntil = 0;

      const cfg = Object.assign({ mode: 'ONLINE' }, msg.config);
      const { isGrid, nodes } = prepareBoardUI(cfg);
      const nodeByVal = new Map(nodes.map((n) => [n.value, n]));
      const records = [];

      (msg.claims || []).forEach((claim) => {
        const node = nodeByVal.get(claim.value);
        if (!node) return;
        if (claim.status === 'FOUND') {
          node.status = 'FOUND_SLOT';
          node.ownerSlot = claim.slot || 0;
          records.push({
            number: claim.value,
            durationMs: claim.durationMs,
            playerName: claim.playerName || 'Player',
            slot: claim.slot || 0
          });
        } else {
          node.status = 'MISSED_REVEALED';
        }
      });

      game = {
        config: cfg,
        phase: msg.phase === 'TIMEOUT_REVEAL' ? 'TIMEOUT_REVEAL' : 'PLAYING',
        pausedByUser: false,
        nodes,
        targetQueue: [],
        targetNumber: msg.currentTarget !== undefined ? msg.currentTarget : null,
        activeIndex: 0,
        p1: Engine.createEmptyStats(currentDisplayName(), 0),
        players: [],
        findRecords: records,
        completedCount: msg.completedCount || 0,
        remainingMs: msg.remainingMs !== undefined ? msg.remainingMs : cfg.roundDurationMs,
        deadlineMs: 0,
        lastTickSec: -1
      };

      renderPreparedBoard(isGrid, cfg);
      online.wasLocked = false;
      syncHandicapCurtain();
      updateScoresVisual();
      updateTargetVisual(true);
      updateTimerVisual();

      if (game.phase === 'PLAYING' && game.targetNumber !== null) {
        startRoundTimer(game.remainingMs);
      }
    }

    function handleOnlineMessage(msg) {
      if (!msg || !msg.type) return;

      if (msg.type === 'Welcome') {
        online.connected = true;
        online.lobbyMinimized = false;
        online.myPlayerId = msg.playerId;
        online.mySlot = msg.slot;
        online.roomCode = msg.roomCode;
        syncHomeUI();
        return;
      }

      if (msg.type === 'ErrorMessage') {
        showToast(msg.message || 'Room action failed.');
        return;
      }

      if (msg.type === 'PlayersUpdated') {
        online.hostId = msg.hostId;
        if (msg.maxPlayers) online.maxPlayers = msg.maxPlayers;
        if (msg.teamMode !== undefined) online.teamMode = Boolean(msg.teamMode);
        if (msg.handicapPoints !== undefined) online.handicapPoints = msg.handicapPoints || 0;
        if (msg.lateTeam !== undefined) online.lateTeam = msg.lateTeam;
        online.players = msg.players || [];
        if (online.phase === 'LOBBY') {
          renderOnlineLobby();
        } else if (activeScreen === 'GAME' && game.config && game.config.mode === 'ONLINE') {
          syncHandicapCurtain();
          updateScoresVisual();
          updateTargetVisual(false);
        } else if (activeScreen === 'RESULTS' && game.config && game.config.mode === 'ONLINE') {
          renderResults();
        }
        return;
      }

      if (msg.type === 'RoomSnapshot') {
        online.hostId = msg.hostId;
        if (msg.maxPlayers) online.maxPlayers = msg.maxPlayers;
        if (msg.teamMode !== undefined) online.teamMode = Boolean(msg.teamMode);
        if (msg.handicapPoints !== undefined) online.handicapPoints = msg.handicapPoints || 0;
        if (msg.lateTeam !== undefined) online.lateTeam = msg.lateTeam;
        online.phase = msg.phase;
        online.players = msg.players || [];

        if (isOnlineHost() && online.pendingCreateTeamMode && !online.teamMode) {
          online.pendingCreateTeamMode = false;
          onlineClient.send({ type: 'SetTeamMode', teamMode: true });
        } else {
          online.pendingCreateTeamMode = false;
        }
        if (isOnlineHost() && online.pendingCreateSize && online.pendingCreateSize !== online.maxPlayers) {
          const requestedSize = online.pendingCreateSize;
          online.pendingCreateSize = 0;
          onlineClient.send({ type: 'SetMaxPlayers', maxPlayers: requestedSize });
        } else {
          online.pendingCreateSize = 0;
        }
        if (isOnlineHost() && online.pendingCreateHandicap > 0) {
          const pts = online.pendingCreateHandicap;
          online.pendingCreateHandicap = 0;
          onlineClient.send({ type: 'SetHandicapPoints', points: pts });
        } else {
          online.pendingCreateHandicap = 0;
        }
        if (isOnlineHost() && online.pendingCreateLateTeam !== null) {
          const team = online.pendingCreateLateTeam;
          online.pendingCreateLateTeam = null;
          onlineClient.send({ type: 'SetTeamLateStart', team });
        } else {
          online.pendingCreateLateTeam = null;
        }

        if (msg.phase === 'LOBBY') {
          cancelTimers();
          game.phase = 'READY';
          syncHandicapCurtain();
          overlayPause.hidden = true;
          overlayHandoff.hidden = true;
          if (activeScreen !== 'HOME') showScreen('HOME');
          renderOnlineLobby();
          if (!online.lobbyMinimized) {
            overlayOnlineLobby.hidden = false;
          }
          syncHomeUI();
          return;
        }

        if (msg.phase === 'PLAYING' || msg.phase === 'TIMEOUT_REVEAL') {
          online.lobbyMinimized = false;
          syncOnlineBoardFromSnapshot(msg);
          return;
        }

        if (msg.phase === 'FINISHED') {
          online.lobbyMinimized = false;
          overlayOnlineLobby.hidden = true;
          if (!game.config || game.config.mode !== 'ONLINE') {
            const cfg = Object.assign({ mode: 'ONLINE' }, msg.config || {
              maxNumber: settings.maxNumber,
              roundDurationMs: settings.timerSeconds * 1000,
              layout: settings.layout,
              ruleMode: settings.ruleMode,
              boardSeed: 1
            });
            game.config = cfg;
            game.nodes = Array.from({ length: cfg.maxNumber }, (_, i) => ({ value: i + 1, status: 'IDLE' }));
          }
          finishOnlineMatch(msg.players || [], msg.slowest || []);
        }
        return;
      }

      if (msg.type === 'NumberClaimed') {
        if (!game.config || game.config.mode !== 'ONLINE') return;
        if (rafTimerId !== null) {
          root.cancelAnimationFrame(rafTimerId);
          rafTimerId = null;
        }
        const node = game.nodes.find((n) => n.value === msg.value);
        if (node) {
          node.status = 'FOUND_SLOT';
          node.ownerSlot = msg.slot || 0;
        }
        online.players = msg.players || [];
        game.completedCount = msg.completedCount || game.completedCount + 1;
        game.findRecords.push({
          number: msg.value,
          durationMs: msg.elapsedMs,
          playerName: msg.playerName,
          slot: msg.slot || 0
        });

        const winner = online.players.find((p) => p.id === msg.playerId);
        Audio.playCorrect(winner ? winner.streak : 1);
        syncBoardVisual({
          wrongFlash: null,
          correctBurst: { value: msg.value, startTime: performance.now(), slot: msg.slot || 0 }
        });
        syncHandicapCurtain();
        updateScoresVisual();

        if (msg.finished) {
          finishOnlineMatch(online.players, msg.slowest || []);
        } else {
          game.targetNumber = msg.nextTarget;
          game.remainingMs = msg.roundDurationMs;
          game.lastTickSec = -1;
          game.phase = 'PLAYING';
          updateTargetVisual(true);
          startRoundTimer(msg.roundDurationMs);
        }
        return;
      }

      if (msg.type === 'WrongTap') {
        if (!game.config || game.config.mode !== 'ONLINE') return;
        online.players = msg.players || [];
        updateScoresVisual();
        if (msg.playerId === online.myPlayerId) {
          Audio.playWrong();
          if (game.config.layout === 'SHUFFLED_GRID') {
            gridRenderer.flashWrong(msg.value);
          } else {
            syncBoardVisual({ wrongFlash: { value: msg.value, startTime: performance.now() } });
          }
          if (msg.penaltyMs > 0) {
            online.lockoutUntil = performance.now() + msg.penaltyMs;
            penaltyBadge.textContent = `-${Math.round(msg.penaltyMs / 1000)}s lock`;
            penaltyBadge.classList.remove('penalty-badge--show');
            void penaltyBadge.offsetWidth;
            penaltyBadge.classList.add('penalty-badge--show');
          }
        }
        return;
      }

      if (msg.type === 'RoundTimedOut') {
        if (!game.config || game.config.mode !== 'ONLINE') return;
        if (rafTimerId !== null) {
          root.cancelAnimationFrame(rafTimerId);
          rafTimerId = null;
        }
        const node = game.nodes.find((n) => n.value === msg.missedValue);
        if (node) node.status = 'MISSED_REVEALED';
        online.players = msg.players || [];
        game.completedCount = msg.completedCount || game.completedCount + 1;
        game.phase = 'TIMEOUT_REVEAL';
        Audio.playTimeout();
        updateScoresVisual();
        syncHandicapCurtain();
        updateTargetVisual(false);
        syncBoardVisual({ timeoutReveal: true, wrongFlash: null });
        return;
      }

      if (msg.type === 'NextRound') {
        if (!game.config || game.config.mode !== 'ONLINE') return;
        game.targetNumber = msg.currentTarget;
        game.remainingMs = msg.roundDurationMs;
        game.lastTickSec = -1;
        game.phase = 'PLAYING';
        syncBoardVisual({ timeoutReveal: false });
        syncHandicapCurtain();
        updateTargetVisual(true);
        startRoundTimer(msg.roundDurationMs);
        return;
      }

      if (msg.type === 'MatchFinished') {
        if (!game.config || game.config.mode !== 'ONLINE') return;
        finishOnlineMatch(msg.players || [], msg.slowest || []);
      }
    }

    function handleNodeTap(value) {
      if (game.phase !== 'PLAYING' || game.targetNumber === null) return;
      const node = game.nodes.find((n) => n.value === value);
      if (!node || node.status !== 'IDLE') return;

      Audio.unlock();

      if (game.config && game.config.mode === 'ONLINE') {
        if (isLocalHandicapLocked()) {
          showToast('Waiting for handicap points before claiming…');
          return;
        }
        if (performance.now() < online.lockoutUntil) {
          showToast('Tap cooldown active…');
          return;
        }
        onlineClient.send({ type: 'ClaimNumber', value });
        return;
      }

      const isPass = game.config.mode === 'PASS_AND_PLAY';
      const stats = activeStats();

      if (value === game.targetNumber) {
        if (rafTimerId !== null) {
          root.cancelAnimationFrame(rafTimerId);
          rafTimerId = null;
        }
        const elapsed = Math.max(0, Math.round(game.config.roundDurationMs - game.remainingMs));
        if (isPass) {
          node.status = 'FOUND_SLOT';
          node.ownerSlot = stats.slot;
          game.findRecords.push({ number: value, durationMs: elapsed, playerName: stats.name, slot: stats.slot });
        } else {
          node.status = 'FOUND_P1';
          game.findRecords.push({ number: value, durationMs: elapsed, playerName: stats.name });
        }
        stats.foundCount += 1;
        stats.streak += 1;
        if (stats.streak > stats.bestStreak) stats.bestStreak = stats.streak;
        stats.findDurationsMs.push(elapsed);
        game.completedCount += 1;

        Audio.playCorrect(stats.streak);
        syncBoardVisual({
          wrongFlash: null,
          correctBurst: isPass
            ? { value, startTime: performance.now(), slot: stats.slot }
            : { value, startTime: performance.now() }
        });

        if (arcadeRun && game.config.mode === 'SOLO') {
          const lvl = Engine.getArcadeLevel(arcadeRun.level);
          arcadeRun.levelFound += 1;
          arcadeRun.totalFound += 1;
          arcadeRun.streak = stats.streak;
          if (stats.bestStreak > arcadeRun.bestStreak) arcadeRun.bestStreak = stats.bestStreak;
          arcadeRun.score += Engine.calcArcadePoints(game.remainingMs, game.config.roundDurationMs, stats.streak, lvl.level);
          arcadeRun.durationsMs.push(elapsed);
          arcadeRun.findRecords.push({ number: value, durationMs: elapsed, playerName: `Level ${lvl.level}` });
          updateScoresVisual();

          if (arcadeRun.levelFound >= lvl.goalCount || game.targetQueue.length === 0) {
            if (lvl.level < Engine.ARCADE_LEVELS.length) {
              showArcadeLevelClear(lvl);
            } else {
              finishArcadeRun(true);
            }
            return;
          }
        } else {
          updateScoresVisual();
        }

        const nextTarget = game.targetQueue.shift();
        if (nextTarget === undefined) {
          finishMatch();
          return;
        }

        game.targetNumber = nextTarget;
        game.remainingMs = game.config.roundDurationMs;
        game.lastTickSec = -1;

        if (game.config.mode === 'PASS_AND_PLAY') {
          game.phase = 'TURN_TRANSITION';
          transitionTimeoutId = root.setTimeout(() => {
            game.activeIndex = (game.activeIndex + 1) % game.players.length;
            showTurnHandoff();
          }, HANDOFF_BEAT_MS);
        } else {
          updateTargetVisual(true);
          startRoundTimer(game.config.roundDurationMs);
        }
      } else {
        stats.streak = 0;
        stats.wrongTapCount += 1;
        if (arcadeRun && game.config.mode === 'SOLO') {
          arcadeRun.streak = 0;
          arcadeRun.totalWrong += 1;
        }
        Audio.playWrong();
        updateScoresVisual();

        if (game.config.layout === 'SHUFFLED_GRID') {
          gridRenderer.flashWrong(value);
        } else {
          syncBoardVisual({ wrongFlash: { value, startTime: performance.now() } });
        }

        if (game.config.ruleMode === 'ARCADE') {
          const penaltyMs = game.config.penaltyMs || 2000;
          penaltyBadge.textContent = `-${Math.round(penaltyMs / 1000)}s`;
          penaltyBadge.classList.remove('penalty-badge--show');
          void penaltyBadge.offsetWidth;
          penaltyBadge.classList.add('penalty-badge--show');
          const adjusted = Math.max(0, game.remainingMs - penaltyMs);
          game.remainingMs = adjusted;
          updateTimerVisual();
          if (adjusted <= 0) {
            if (rafTimerId !== null) {
              root.cancelAnimationFrame(rafTimerId);
              rafTimerId = null;
            }
            handleTimeout();
          } else {
            startRoundTimer(adjusted);
          }
        }
      }
    }

    function showArcadeLevelClear(clearedLvl) {
      cancelTimers();
      game.phase = 'LEVEL_CLEAR';
      Audio.playVictory();
      let gotBonus = false;
      if (arcadeRun.levelMissed === 0 && arcadeRun.lives < Engine.ARCADE_MAX_LIVES) {
        arcadeRun.lives += 1;
        gotBonus = true;
      }
      const nextLvl = Engine.getArcadeLevel(clearedLvl.level + 1);
      arcadeLevelKicker.textContent = `LEVEL ${clearedLvl.level} (${clearedLvl.title.toUpperCase()}) CLEAR!`;
      arcadeLevelTitle.textContent = `Next: Level ${nextLvl.level} — ${nextLvl.title}`;
      arcadeLevelBody.textContent =
        `1–${nextLvl.maxNumber} board · Find ${nextLvl.goalCount} · ${Engine.formatSeconds(nextLvl.roundDurationMs)} each · -${Math.round(nextLvl.penaltyMs / 1000)}s mis-tap`;
      arcadeLevelBonus.hidden = !gotBonus;
      btnArcadeNext.textContent = `Start Level ${nextLvl.level}`;
      overlayArcadeLevel.hidden = false;
    }

    function finishArcadeRun(wonAll) {
      cancelTimers();
      game.phase = 'COMPLETED';
      game.targetNumber = null;
      game.remainingMs = 0;
      arcadeRun.wonAll = Boolean(wonAll);
      syncBoardVisual({ timeoutReveal: false });
      if (wonAll) Audio.playVictory();
      else Audio.playTimeout();

      settings = Storage.recordArcadeResult(settings, arcadeRun.level, arcadeRun.score, arcadeRun.bestStreak);
      syncHomeUI();

      game.p1 = {
        name: arcadeRun.playerName,
        foundCount: arcadeRun.totalFound,
        missedCount: arcadeRun.totalMissed,
        wrongTapCount: arcadeRun.totalWrong,
        streak: arcadeRun.streak,
        bestStreak: arcadeRun.bestStreak,
        findDurationsMs: arcadeRun.durationsMs
      };
      game.findRecords = arcadeRun.findRecords;

      renderResults();
      showScreen('RESULTS');
      if (wonAll) {
        stopConfetti = NJ.launchConfetti(confettiCanvas);
      }
    }

    function handleTimeout() {
      if (game.targetNumber === null) return;
      const missedVal = game.targetNumber;
      const node = game.nodes.find((n) => n.value === missedVal);
      if (node) node.status = 'MISSED_REVEALED';

      const stats = activeStats();
      stats.missedCount += 1;
      stats.streak = 0;
      game.completedCount += 1;
      game.phase = 'TIMEOUT_REVEAL';

      if (arcadeRun && game.config.mode === 'SOLO') {
        arcadeRun.lives = Math.max(0, arcadeRun.lives - 1);
        arcadeRun.levelMissed += 1;
        arcadeRun.totalMissed += 1;
        arcadeRun.streak = 0;
      }

      Audio.playTimeout();
      updateScoresVisual();
      updateTargetVisual(false);
      syncBoardVisual({ timeoutReveal: true, wrongFlash: null });

      transitionTimeoutId = root.setTimeout(() => {
        if (arcadeRun && game.config.mode === 'SOLO' && (arcadeRun.lives <= 0 || game.targetQueue.length === 0)) {
          finishArcadeRun(false);
          return;
        }
        const nextTarget = game.targetQueue.shift();
        if (nextTarget === undefined) {
          finishMatch();
          return;
        }
        game.targetNumber = nextTarget;
        game.remainingMs = game.config.roundDurationMs;
        game.lastTickSec = -1;
        syncBoardVisual({ timeoutReveal: false });

        if (game.config.mode === 'PASS_AND_PLAY') {
          game.activeIndex = (game.activeIndex + 1) % game.players.length;
          showTurnHandoff();
        } else {
          game.phase = 'PLAYING';
          updateTargetVisual(true);
          startRoundTimer(game.config.roundDurationMs);
        }
      }, TIMEOUT_REVEAL_MS);
    }

    function finishMatch() {
      cancelTimers();
      game.phase = 'COMPLETED';
      game.targetNumber = null;
      game.remainingMs = 0;
      syncBoardVisual({ timeoutReveal: false });
      Audio.playVictory();

      if (game.config.mode === 'SOLO') {
        settings = Storage.recordSoloResult(
          settings,
          game.p1.foundCount,
          game.p1.bestStreak,
          Engine.averageMs(game.p1)
        );
        syncHomeUI();
      }

      renderResults();
      showScreen('RESULTS');
      const anyFound = game.config.mode === 'PASS_AND_PLAY'
        ? game.players.some((p) => p.foundCount > 0)
        : game.p1.foundCount > 0;
      if (anyFound) {
        stopConfetti = NJ.launchConfetti(confettiCanvas);
      }
    }

    function finishOnlineMatch(players, slowestClaims) {
      cancelTimers();
      online.players = players;
      online.phase = 'FINISHED';
      game.phase = 'COMPLETED';
      syncHandicapCurtain();
      game.targetNumber = null;
      game.remainingMs = 0;
      if (slowestClaims && slowestClaims.length) {
        game.findRecords = slowestClaims.map((c) => ({
          number: c.value,
          durationMs: c.durationMs,
          playerName: c.playerName || 'Player',
          slot: c.slot || 0
        }));
      }
      syncBoardVisual({ timeoutReveal: false });
      Audio.playVictory();

      renderResults();
      showScreen('RESULTS');
      if (players.some((p) => p.foundCount > 0)) {
        stopConfetti = NJ.launchConfetti(confettiCanvas);
      }
    }

    function buildStatCard(title, stats, variantClass, slot) {
      const card = document.createElement('div');
      card.className = `card stats-card ${variantClass || ''}`;
      if (slot !== undefined) {
        card.style.setProperty('--slot-color', `var(--slot-${slot % 4})`);
      }
      const heading = document.createElement('div');
      heading.className = 'stats-card__title';
      heading.textContent = title;
      card.appendChild(heading);

      const avg = stats.avgMs !== undefined ? stats.avgMs : Engine.averageMs(stats);
      const fast = stats.fastestMs !== undefined ? stats.fastestMs : Engine.fastestMs(stats);
      const rows = [];
      if (stats.arcadeLevel !== undefined) {
        rows.push(['Level Reached', `${stats.arcadeLevel} / ${Engine.ARCADE_LEVELS.length}`]);
        rows.push(['Score', `${stats.arcadeScore} pts`]);
      }
      rows.push(
        ['Found', String(stats.foundCount)],
        ['Best Streak', String(stats.bestStreak)],
        ['Avg Time', avg > 0 ? Engine.formatSeconds(avg) : '—'],
        ['Fastest', fast > 0 ? Engine.formatSeconds(fast) : '—'],
        ['Mis-taps', String(stats.wrongTapCount)]
      );
      if (stats.missedCount !== undefined) {
        rows.splice(stats.arcadeLevel !== undefined ? 3 : 1, 0, ['Missed', String(stats.missedCount)]);
      }
      rows.forEach(([label, val]) => {
        const row = document.createElement('div');
        row.className = 'stat-row';
        const lEl = document.createElement('span');
        lEl.textContent = label;
        const vEl = document.createElement('strong');
        vEl.className = 'tnum';
        vEl.textContent = val;
        row.appendChild(lEl);
        row.appendChild(vEl);
        card.appendChild(row);
      });
      if (stats.members && stats.members.length) {
        const list = document.createElement('div');
        list.className = 'team-members-list';
        stats.members.forEach((m) => {
          const mRow = document.createElement('div');
          mRow.className = 'team-member-row';
          const nameSpan = document.createElement('span');
          const you = m.id === online.myPlayerId ? ' (You)' : '';
          nameSpan.textContent = `${m.name}${you}`;
          const scoreStrong = document.createElement('strong');
          scoreStrong.className = 'tnum';
          const mAvg = m.avgMs > 0 ? ` · ${Engine.formatSeconds(m.avgMs)}` : '';
          scoreStrong.textContent = `${m.foundCount} found${mAvg}`;
          mRow.appendChild(nameSpan);
          mRow.appendChild(scoreStrong);
          list.appendChild(mRow);
        });
        card.appendChild(list);
      }
      return card;
    }

    function renderResults() {
      const titleEl = el('results-title');
      const subEl = el('results-subtitle');
      const tieEl = el('results-tiebreak');
      const statsGrid = el('results-stats-grid');
      const slowestCard = el('slowest-card');
      const slowestList = el('slowest-list');
      const isOnline = game.config && game.config.mode === 'ONLINE';

      statsGrid.innerHTML = '';
      tieEl.hidden = true;

      if (isOnline) {
        const host = isOnlineHost();
        const isTeamMatch = Boolean(game.config.teamMode || online.teamMode);
        const outcome = isTeamMatch
          ? Engine.resolveTeamOutcome(online.players)
          : Engine.resolveOnlineOutcome(online.players);
        btnPlayNew.hidden = !host;
        btnRematch.hidden = !host;
        btnResultsLobby.hidden = !host;
        btnResultsBackLabel.textContent = 'Room Lobby';
        resultsWaitingNote.hidden = host;
        el('btn-copy-result-link').textContent = 'Share Room';
        btnResultsHomeLabel.textContent = 'Leave Room';

        statsGrid.className = outcome.ranked.length > 1 ? 'stats-grid stats-grid--two' : 'stats-grid';
        if (outcome.type === 'WINNER') {
          titleEl.textContent = `${outcome.winner.name} Wins!`;
          if (outcome.tieBreak) {
            tieEl.textContent = isTeamMatch
              ? 'Tie broken by fastest team average find time'
              : 'Tie broken by fastest average find time';
            tieEl.hidden = false;
          }
        } else {
          titleEl.textContent = "It's a Draw!";
        }
        subEl.textContent = outcome.ranked
          .map((p, idx) => `#${idx + 1} ${p.name} (${p.foundCount})`)
          .join(' · ');

        const me = online.players.find((p) => p.id === online.myPlayerId);
        const myTeam = me ? (me.team || 0) : -1;
        outcome.ranked.forEach((p) => {
          const suffix = isTeamMatch
            ? (p.team === myTeam ? ' (Your Team)' : '')
            : (p.id === online.myPlayerId ? ' (You)' : '');
          statsGrid.appendChild(buildStatCard(`${p.name}${suffix}`, p, 'stats-card--online', p.slot));
        });
      } else {
        btnPlayNew.hidden = false;
        btnRematch.hidden = false;
        btnResultsLobby.hidden = false;
        btnResultsBackLabel.textContent = 'Back';
        resultsWaitingNote.hidden = true;
        el('btn-copy-result-link').textContent = 'Share Seed';
        btnResultsHomeLabel.textContent = 'Home';

        if (arcadeRun && game.config.mode === 'SOLO') {
          const clearedCount = arcadeRun.wonAll ? Engine.ARCADE_LEVELS.length : arcadeRun.level - 1;
          titleEl.textContent = arcadeRun.wonAll ? 'Arcade Champion!' : `Game Over — Level ${arcadeRun.level}`;
          subEl.textContent = `${arcadeRun.playerName} · ${arcadeRun.score} pts · ${clearedCount}/${Engine.ARCADE_LEVELS.length} levels cleared`;
          statsGrid.className = 'stats-grid';
          statsGrid.appendChild(
            buildStatCard(
              `${arcadeRun.playerName} — ARCADE RUN`,
              Object.assign({}, game.p1, { arcadeLevel: arcadeRun.level, arcadeScore: arcadeRun.score })
            )
          );
        } else if (game.config.mode === 'SOLO') {
          titleEl.textContent = 'Round Complete!';
          subEl.textContent = `${game.p1.name}: ${game.p1.foundCount} of ${game.nodes.length} found`;
          statsGrid.className = 'stats-grid';
          statsGrid.appendChild(buildStatCard(`${game.p1.name} — PERFORMANCE`, game.p1));
        } else {
          const outcome = Engine.resolveMultiOutcome(game.players);
          statsGrid.className = outcome.ranked.length > 1 ? 'stats-grid stats-grid--two' : 'stats-grid';
          if (outcome.type === 'WINNER') {
            titleEl.textContent = `${outcome.winner.name} Wins!`;
            if (outcome.tieBreak) {
              tieEl.textContent = 'Tie broken by fastest average find time';
              tieEl.hidden = false;
            }
          } else {
            titleEl.textContent = "It's a Draw!";
          }
          subEl.textContent = outcome.ranked
            .map((p, idx) => `#${idx + 1} ${p.name} (${p.foundCount})`)
            .join(' · ');
          outcome.ranked.forEach((p) => {
            statsGrid.appendChild(buildStatCard(p.name, p, 'stats-card--online', p.slot));
          });
        }
      }

      const slowest = Engine.getSlowestFive(game.findRecords);
      slowestList.innerHTML = '';
      if (slowest.length > 0) {
        slowestCard.hidden = false;
        slowest.forEach((rec) => {
          const item = document.createElement('div');
          item.className = 'slowest-item';
          const left = document.createElement('div');
          left.className = 'slowest-item__left';
          const badge = document.createElement('span');
          if (rec.slot !== undefined) {
            badge.className = 'num-badge num-badge--online';
            badge.style.setProperty('--slot-color', `var(--slot-${rec.slot % 4})`);
            badge.style.setProperty('--slot-soft', `var(--slot-${rec.slot % 4}-soft)`);
          } else {
            badge.className = 'num-badge';
          }
          badge.textContent = `#${rec.number}`;
          const name = document.createElement('span');
          name.textContent = rec.playerName || game.p1.name;
          name.className = 'helper-text';
          name.style.margin = '0';
          left.appendChild(badge);
          left.appendChild(name);

          const dur = document.createElement('strong');
          dur.className = 'tnum';
          dur.textContent = Engine.formatSeconds(rec.durationMs);
          item.appendChild(left);
          item.appendChild(dur);
          slowestList.appendChild(item);
        });
      } else {
        slowestCard.hidden = true;
      }
    }

    function pauseGame(byUser) {
      if (game.phase !== 'PLAYING' || (game.config && game.config.mode === 'ONLINE')) return;
      if (rafTimerId !== null) {
        root.cancelAnimationFrame(rafTimerId);
        rafTimerId = null;
      }
      game.remainingMs = Math.max(0, game.deadlineMs - performance.now());
      game.phase = 'PAUSED';
      game.pausedByUser = Boolean(byUser);
      pauseRemainingText.textContent = `${Engine.formatSeconds(game.remainingMs)} remaining`;
      overlayPause.hidden = false;
    }

    function resumeGame() {
      if (game.phase !== 'PAUSED') return;
      overlayPause.hidden = true;
      game.phase = 'PLAYING';
      game.pausedByUser = false;
      startRoundTimer(game.remainingMs);
    }

    function buildShareUrl(config) {
      const base = root.location.href.split('?')[0].split('#')[0];
      if (online.roomCode && (settings.mode === 'ONLINE' || (config && config.mode === 'ONLINE'))) {
        const q = new URLSearchParams({
          mode: 'ONLINE',
          room: online.roomCode
        });
        return `${base}?${q.toString()}`;
      }
      const cfg = config || {
        boardSeed: BoardGenerator.normalizeSeed(seedInput.value.trim()),
        maxNumber: settings.maxNumber,
        roundDurationMs: settings.timerSeconds * 1000,
        layout: settings.layout,
        ruleMode: settings.ruleMode,
        mode: settings.mode
      };
      const q = new URLSearchParams({
        seed: String(cfg.boardSeed),
        max: String(cfg.maxNumber),
        timer: String(Math.round(cfg.roundDurationMs / 1000)),
        layout: cfg.layout,
        rule: cfg.ruleMode,
        mode: cfg.mode
      });
      return `${base}?${q.toString()}`;
    }

    function copyText(text, successMsg) {
      if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
        root.navigator.clipboard.writeText(text).then(
          () => showToast(successMsg),
          () => fallbackCopy(text, successMsg)
        );
      } else {
        fallbackCopy(text, successMsg);
      }
    }

    function fallbackCopy(text, successMsg) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        showToast(successMsg);
      } catch (_) {
        showToast('Could not copy automatically.');
      }
    }

    function quitToHome() {
      cancelTimers();
      game.phase = 'READY';
      syncHandicapCurtain();
      overlayHandoff.hidden = true;
      overlayPause.hidden = true;
      overlayArcadeLevel.hidden = true;
      arcadeRun = null;
      if (online.connected) {
        leaveOnlineRoom();
        return;
      }
      game.phase = 'READY';
      syncHomeUI();
      showScreen('HOME');
    }

    // Wire up Settings Chips
    document.querySelectorAll('[data-setting]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.setting;
        let val = btn.dataset.value;
        if (key === 'timerSeconds' || key === 'maxNumber') val = Number(val);
        if (key === 'mode' && val !== 'ONLINE' && online.connected) {
          leaveOnlineRoom();
        }
        settings[key] = val;
        Storage.saveSettings(settings);
        syncHomeUI();
      });
    });

    document.querySelectorAll('[data-pass-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.passAndPlayCount = Number(btn.dataset.passCount);
        Storage.saveSettings(settings);
        syncHomeUI();
      });
    });

    let lastLoggedPlayerName = settings.player1Name || 'Player 1';

    [
      [p1Input, 'player1Name', 'Player 1'],
      [p2Input, 'player2Name', 'Player 2'],
      [p3Input, 'player3Name', 'Player 3'],
      [p4Input, 'player4Name', 'Player 4']
    ].forEach(([inputEl, key, fallback], idx) => {
      inputEl.addEventListener('input', () => {
        settings[key] = inputEl.value.trim() || fallback;
        Storage.saveSettings(settings);
        if (idx === 0 && online.connected && document.activeElement !== lobbyNameInput) {
          lobbyNameInput.value = inputEl.value;
        }
      });
      inputEl.addEventListener('blur', () => {
        inputEl.value = inputEl.value.trim() || fallback;
        settings[key] = inputEl.value;
        Storage.saveSettings(settings);
        if (idx === 0 && inputEl.value !== lastLoggedPlayerName) {
          lastLoggedPlayerName = inputEl.value;
          reportActivity('player_login', { name: inputEl.value, mode: settings.mode });
        }
      });
    });

    customTimerInput.addEventListener('input', () => {
      const raw = customTimerInput.value.trim();
      if (!raw) return;
      const val = Math.round(Number(raw));
      if (Number.isFinite(val) && val >= 1 && val <= 300) {
        settings.timerSeconds = val;
        Storage.saveSettings(settings);
        syncHomeUI();
      }
    });
    customTimerInput.addEventListener('blur', () => {
      settings.timerSeconds = clampTimerSeconds(customTimerInput.value);
      customTimerInput.value = String(settings.timerSeconds);
      Storage.saveSettings(settings);
      syncHomeUI();
    });

    document.querySelectorAll('[data-online-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onlineAction = btn.dataset.onlineAction;
        syncHomeUI();
      });
    });

    document.querySelectorAll('[data-create-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        createTeamMode = btn.dataset.createTeam === 'true';
        if (!createTeamMode) createLateTeam = null;
        syncHomeUI();
      });
    });

    document.querySelectorAll('[data-create-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        createRoomSize = Number(btn.dataset.createSize);
        syncHomeUI();
      });
    });

    document.querySelectorAll('[data-create-handicap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        createHandicapPoints = clampHandicapPoints(btn.dataset.createHandicap);
        if (createHandicapPoints === 0) createLateTeam = null;
        syncHomeUI();
      });
    });

    createHandicapInput.addEventListener('input', () => {
      const raw = createHandicapInput.value.trim();
      if (raw === '') return;
      createHandicapPoints = clampHandicapPoints(raw);
      if (createHandicapPoints === 0) createLateTeam = null;
      syncHomeUI();
    });
    createHandicapInput.addEventListener('blur', () => {
      createHandicapPoints = clampHandicapPoints(createHandicapInput.value);
      if (createHandicapPoints === 0) createLateTeam = null;
      createHandicapInput.value = String(createHandicapPoints);
      syncHomeUI();
    });
    createHandicapInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        createHandicapInput.blur();
      }
    });

    document.querySelectorAll('[data-create-late-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.createLateTeam;
        createLateTeam = raw === '' ? null : Number(raw);
        syncHomeUI();
      });
    });

    roomCodeInput.addEventListener('input', () => {
      const upper = roomCodeInput.value.toUpperCase();
      if (upper !== roomCodeInput.value) {
        const start = roomCodeInput.selectionStart;
        const end = roomCodeInput.selectionEnd;
        roomCodeInput.value = upper;
        if (start !== null && end !== null) {
          roomCodeInput.setSelectionRange(start, end);
        }
      }
    });

    roomCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && settings.mode === 'ONLINE' && onlineAction === 'JOIN') {
        e.preventDefault();
        joinOrOpenOnlineLobby();
      }
    });

    lobbyNameInput.addEventListener('input', () => {
      const nextName = lobbyNameInput.value.trim() || 'Player 1';
      settings.player1Name = nextName;
      p1Input.value = lobbyNameInput.value;
      Storage.saveSettings(settings);
      if (nameSyncTimeoutId) root.clearTimeout(nameSyncTimeoutId);
      nameSyncTimeoutId = root.setTimeout(() => {
        onlineClient.send({ type: 'Join', name: nextName });
      }, 160);
    });
    lobbyNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (nameSyncTimeoutId) root.clearTimeout(nameSyncTimeoutId);
        onlineClient.send({ type: 'Join', name: lobbyNameInput.value.trim() || 'Player 1' });
      }
    });

    el('lobby-btn-copy').addEventListener('click', () => {
      const url = buildShareUrl(null);
      if (url) copyText(url, 'Room invite link copied!');
    });
    document.querySelectorAll('[data-lobby-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onlineClient.send({ type: 'SetTeamMode', teamMode: btn.dataset.lobbyTeam === 'true' });
      });
    });
    document.querySelectorAll('[data-room-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onlineClient.send({ type: 'SetMaxPlayers', maxPlayers: Number(btn.dataset.roomSize) });
      });
    });
    document.querySelectorAll('[data-handicap-pts]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const points = Number(btn.dataset.handicapPts) || 0;
        onlineClient.send({ type: 'SetHandicapPoints', points });
      });
    });
    lobbyHandicapInput.addEventListener('input', () => {
      const raw = lobbyHandicapInput.value.trim();
      if (raw === '') return;
      const val = clampHandicapPoints(raw);
      if (handicapSyncTimeoutId) root.clearTimeout(handicapSyncTimeoutId);
      handicapSyncTimeoutId = root.setTimeout(() => {
        onlineClient.send({ type: 'SetHandicapPoints', points: val });
      }, 180);
    });
    lobbyHandicapInput.addEventListener('blur', () => {
      if (handicapSyncTimeoutId) root.clearTimeout(handicapSyncTimeoutId);
      const val = clampHandicapPoints(lobbyHandicapInput.value);
      lobbyHandicapInput.value = String(val);
      onlineClient.send({ type: 'SetHandicapPoints', points: val });
    });
    lobbyHandicapInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        lobbyHandicapInput.blur();
      }
    });
    document.querySelectorAll('[data-late-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.lateTeam;
        onlineClient.send({ type: 'SetTeamLateStart', team: raw === '' ? null : Number(raw) });
      });
    });
    lobbyBtnReady.addEventListener('click', () => {
      Audio.unlock();
      const me = online.players.find((p) => p.id === online.myPlayerId);
      if (me) onlineClient.send({ type: 'SetReady', ready: !me.ready });
    });
    lobbyBtnStart.addEventListener('click', () => {
      Audio.unlock();
      startOnlineMatch();
    });
    lobbyBtnSettings.addEventListener('click', () => {
      online.lobbyMinimized = true;
      overlayOnlineLobby.hidden = true;
      syncHomeUI();
    });
    el('lobby-btn-leave').addEventListener('click', leaveOnlineRoom);

    function toggleSound() {
      settings.soundEnabled = !settings.soundEnabled;
      Audio.setPreferences(settings.soundEnabled, settings.hapticsEnabled);
      Storage.saveSettings(settings);
      syncHomeUI();
      if (settings.soundEnabled) {
        Audio.unlock();
        Audio.playCorrect(1);
        showToast('Sound on');
      } else {
        showToast('Sound muted');
      }
    }

    function setThemeMode(nextTheme, label) {
      settings.themeMode = nextTheme;
      applyTheme(nextTheme);
      Storage.saveSettings(settings);
      syncHomeUI();
      if (activeScreen === 'GAME' && game.config && game.config.layout !== 'SHUFFLED_GRID') {
        canvasRenderer.draw();
      }
      showToast(label);
    }

    function toggleTheme() {
      if (settings.themeMode === 'SAATHVIKA' || settings.themeMode === 'GOLDEN') return;
      const next = isEffectiveDark(settings.themeMode) ? 'LIGHT' : 'DARK';
      setThemeMode(next, next === 'DARK' ? 'Dark mode' : 'Light mode');
    }

    function openThemePicker() {
      syncHomeUI();
      modalThemes.hidden = false;
    }

    el('btn-sound').addEventListener('click', toggleSound);
    el('btn-sound-game').addEventListener('click', toggleSound);

    el('btn-haptics').addEventListener('click', () => {
      settings.hapticsEnabled = !settings.hapticsEnabled;
      Audio.setPreferences(settings.soundEnabled, settings.hapticsEnabled);
      Storage.saveSettings(settings);
      syncHomeUI();
    });

    el('btn-theme').addEventListener('click', toggleTheme);
    el('btn-theme-game').addEventListener('click', toggleTheme);
    el('btn-theme-picker').addEventListener('click', openThemePicker);
    el('btn-theme-picker-game').addEventListener('click', openThemePicker);
    el('btn-themes-close').addEventListener('click', () => { modalThemes.hidden = true; });
    modalThemes.addEventListener('click', (e) => {
      if (e.target === modalThemes) modalThemes.hidden = true;
    });
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const choice = btn.dataset.themeChoice;
        const labels = {
          LIGHT: 'Default theme',
          SAATHVIKA: 'Saathvika theme',
          GOLDEN: 'Golden theme'
        };
        modalThemes.hidden = true;
        setThemeMode(choice, labels[choice] || 'Theme updated');
      });
    });

    // Unlock Web Audio on the very first user gesture anywhere in the app.
    document.addEventListener('pointerdown', () => Audio.unlock(), { once: true, passive: true });

    el('btn-howto').addEventListener('click', () => { modalHowto.hidden = false; });
    el('btn-howto-close').addEventListener('click', () => { modalHowto.hidden = true; });
    modalHowto.addEventListener('click', (e) => {
      if (e.target === modalHowto) modalHowto.hidden = true;
    });

    el('btn-copy-setup-link').addEventListener('click', () => {
      const url = buildShareUrl(null);
      if (url) copyText(url, 'Challenge link copied!');
    });

    el('btn-start').addEventListener('click', () => {
      if (settings.mode === 'ONLINE') {
        joinOrOpenOnlineLobby();
      } else {
        startMatch(null);
      }
    });
    el('btn-pause').addEventListener('click', () => pauseGame(true));
    el('btn-resume').addEventListener('click', resumeGame);
    function restartCurrentMatch() {
      const baseCfg = arcadeRun
        ? Object.assign({}, game.config, { boardSeed: arcadeRun.baseSeed })
        : game.config;
      startMatch(baseCfg);
    }

    el('btn-restart-same').addEventListener('click', restartCurrentMatch);
    btnArcadeNext.addEventListener('click', () => {
      if (!arcadeRun || game.phase !== 'LEVEL_CLEAR') return;
      Audio.unlock();
      overlayArcadeLevel.hidden = true;
      startArcadeLevel(arcadeRun.level + 1);
    });
    el('btn-back-game').addEventListener('click', () => {
      if (online.connected && isOnlineHost()) {
        onlineClient.send({ type: 'ReturnLobby' });
        return;
      }
      quitToHome();
    });
    el('btn-home-game').addEventListener('click', quitToHome);
    el('btn-pause-home').addEventListener('click', quitToHome);
    el('btn-zoom-reset').addEventListener('click', () => canvasRenderer.resetZoom());

    el('btn-handoff-ready').addEventListener('click', confirmTurnHandoff);
    overlayHandoff.addEventListener('click', (e) => {
      if (e.target === overlayHandoff) confirmTurnHandoff();
    });

    btnPlayNew.addEventListener('click', () => {
      if (game.config && game.config.mode === 'ONLINE') {
        seedInput.value = '';
        startOnlineMatch(BoardGenerator.normalizeSeed(''));
        return;
      }
      const nextCfg = Object.assign({}, game.config, {
        boardSeed: BoardGenerator.normalizeSeed('')
      });
      seedInput.value = '';
      startMatch(nextCfg);
    });
    btnRematch.addEventListener('click', () => {
      if (game.config && game.config.mode === 'ONLINE') {
        startOnlineMatch(game.config.boardSeed);
        return;
      }
      restartCurrentMatch();
    });
    btnResultsLobby.addEventListener('click', () => {
      if (game.config && game.config.mode === 'ONLINE') {
        if (isOnlineHost()) {
          onlineClient.send({ type: 'ReturnLobby' });
        }
      } else {
        quitToHome();
      }
    });
    el('btn-copy-result-link').addEventListener('click', () => {
      const msg = game.config && game.config.mode === 'ONLINE'
        ? 'Room invite link copied!'
        : 'Same-board challenge link copied!';
      const url = buildShareUrl(game.config);
      if (url) copyText(url, msg);
    });
    el('btn-home-results').addEventListener('click', quitToHome);

    // Auto-pause local modes when tab is backgrounded
    document.addEventListener('visibilitychange', () => {
      if (game.config && game.config.mode === 'ONLINE') return;
      if (document.hidden) {
        if (activeScreen === 'GAME' && game.phase === 'PLAYING') {
          pauseGame(false);
        }
      } else if (activeScreen === 'GAME' && game.phase === 'PAUSED' && !game.pausedByUser) {
        resumeGame();
      }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA';
      if (typing) return;

      if (!modalThemes.hidden && e.key === 'Escape') {
        modalThemes.hidden = true;
        return;
      }
      if (!modalHowto.hidden && e.key === 'Escape') {
        modalHowto.hidden = true;
        return;
      }

      if (activeScreen === 'GAME') {
        if (game.phase === 'LEVEL_CLEAR' && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          btnArcadeNext.click();
          return;
        }
        if (game.phase === 'TURN_HANDOFF' && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          confirmTurnHandoff();
          return;
        }
        if ((e.key === 'Escape' || e.key === 'p' || e.key === 'P' || e.key === ' ') && (!game.config || game.config.mode !== 'ONLINE')) {
          if (game.phase === 'PLAYING') {
            e.preventDefault();
            pauseGame(true);
          } else if (game.phase === 'PAUSED') {
            e.preventDefault();
            resumeGame();
          }
          return;
        }
        if ((e.key === 'r' || e.key === 'R') && game.config && game.config.layout !== 'SHUFFLED_GRID') {
          canvasRenderer.resetZoom();
        }
      } else if (activeScreen === 'HOME' && e.key === 'Enter' && modalHowto.hidden && modalThemes.hidden && overlayOnlineLobby.hidden) {
        if (settings.mode === 'ONLINE') joinOrOpenOnlineLobby();
        else startMatch(null);
      }
    });

    syncHomeUI();
    showScreen('HOME');
    reportActivity('player_login', { name: lastLoggedPlayerName, mode: settings.mode });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
