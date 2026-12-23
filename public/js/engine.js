/* Pure state helpers, stats calculation, tie-breaking, and formatters */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});

  function createEmptyStats(name) {
    return {
      name: (name || 'Player').trim() || 'Player',
      foundCount: 0,
      missedCount: 0,
      wrongTapCount: 0,
      streak: 0,
      bestStreak: 0,
      findDurationsMs: []
    };
  }

  function averageMs(stats) {
    if (!stats.findDurationsMs.length) return 0;
    const sum = stats.findDurationsMs.reduce((acc, v) => acc + v, 0);
    return Math.round(sum / stats.findDurationsMs.length);
  }

  function fastestMs(stats) {
    if (!stats.findDurationsMs.length) return 0;
    return Math.min.apply(null, stats.findDurationsMs);
  }

  function formatSeconds(ms) {
    const clamped = Math.max(0, Number(ms) || 0);
    const tenths = Math.floor((clamped + 50) / 100);
    const whole = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return `${whole}.${frac}s`;
  }

  function resolveOutcome(mode, p1, p2) {
    if (mode === 'SOLO') {
      return { type: 'SOLO', stats: p1 };
    }
    if (p1.foundCount > p2.foundCount) {
      return { type: 'WINNER', player: 'P1', name: p1.name, tieBreak: false };
    }
    if (p2.foundCount > p1.foundCount) {
      return { type: 'WINNER', player: 'P2', name: p2.name, tieBreak: false };
    }
    if (p1.foundCount === 0 && p2.foundCount === 0) {
      return { type: 'DRAW' };
    }
    const avg1 = averageMs(p1);
    const avg2 = averageMs(p2);
    if (avg1 < avg2) {
      return { type: 'WINNER', player: 'P1', name: p1.name, tieBreak: true };
    }
    if (avg2 < avg1) {
      return { type: 'WINNER', player: 'P2', name: p2.name, tieBreak: true };
    }
    return { type: 'DRAW' };
  }

  function getSlowestFive(findRecords) {
    return findRecords
      .slice()
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, 5);
  }

  function resolveOnlineOutcome(players) {
    const ranked = (players || []).slice().sort((a, b) => {
      if (b.foundCount !== a.foundCount) return b.foundCount - a.foundCount;
      if (a.foundCount > 0 && a.avgMs !== b.avgMs) return a.avgMs - b.avgMs;
      if (a.foundCount > 0 && a.fastestMs !== b.fastestMs) return a.fastestMs - b.fastestMs;
      return a.slot - b.slot;
    });
    if (!ranked.length || ranked[0].foundCount === 0) {
      return { type: 'DRAW', ranked };
    }
    if (ranked.length === 1) {
      return { type: 'WINNER', winner: ranked[0], tieBreak: false, ranked };
    }
    const first = ranked[0];
    const second = ranked[1];
    if (first.foundCount > second.foundCount) {
      return { type: 'WINNER', winner: first, tieBreak: false, ranked };
    }
    if (first.avgMs < second.avgMs) {
      return { type: 'WINNER', winner: first, tieBreak: true, ranked };
    }
    return { type: 'DRAW', ranked };
  }

  const ARCADE_MAX_LIVES = 3;

  const ARCADE_LEVELS = [
    { level: 1, title: 'Warm-Up',       maxNumber: 20,  goalCount: 8,  roundDurationMs: 14000, penaltyMs: 2000 },
    { level: 2, title: 'Quick Eyes',    maxNumber: 30,  goalCount: 10, roundDurationMs: 12000, penaltyMs: 2000 },
    { level: 3, title: 'Crowd Control', maxNumber: 45,  goalCount: 10, roundDurationMs: 10000, penaltyMs: 2000 },
    { level: 4, title: 'Hot Streak',    maxNumber: 60,  goalCount: 12, roundDurationMs: 9000,  penaltyMs: 3000 },
    { level: 5, title: 'Turbo Hunt',    maxNumber: 80,  goalCount: 12, roundDurationMs: 7500,  penaltyMs: 3000 },
    { level: 6, title: 'Final Rush',    maxNumber: 100, goalCount: 15, roundDurationMs: 6000,  penaltyMs: 3000 }
  ];

  function getArcadeLevel(levelNum) {
    const idx = Math.max(0, Math.min(ARCADE_LEVELS.length - 1, (Number(levelNum) || 1) - 1));
    return ARCADE_LEVELS[idx];
  }

  function calcArcadePoints(remainingMs, roundDurationMs, streak, levelNum) {
    const speedRatio = roundDurationMs > 0 ? Math.max(0, Math.min(1, remainingMs / roundDurationMs)) : 0;
    return 100 + (levelNum - 1) * 25 + Math.min(streak, 10) * 15 + Math.round(speedRatio * 50);
  }

  NJ.Engine = {
    ARCADE_MAX_LIVES,
    ARCADE_LEVELS,
    getArcadeLevel,
    calcArcadePoints,
    createEmptyStats,
    averageMs,
    fastestMs,
    formatSeconds,
    resolveOutcome,
    resolveOnlineOutcome,
    getSlowestFive
  };
})(typeof window !== 'undefined' ? window : globalThis);
