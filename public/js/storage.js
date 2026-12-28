/* Safe localStorage persistence for preferences and solo personal bests */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});
  const KEY = 'number_jumble_web_v1';

  const DEFAULT_SETTINGS = {
    timerSeconds: 15,
    maxNumber: 100,
    layout: 'SCATTERED_FIELD',
    mode: 'SOLO',
    ruleMode: 'FOCUS',
    soundEnabled: true,
    hapticsEnabled: true,
    themeMode: 'SYSTEM',
    player1Name: 'Player 1',
    player2Name: 'Player 2',
    player3Name: 'Player 3',
    player4Name: 'Player 4',
    passAndPlayCount: 2,
    bestFoundSolo: 0,
    bestStreakSolo: 0,
    bestAvgFindMsSolo: 0,
    bestArcadeLevel: 0,
    bestArcadeScore: 0
  };

  function loadSettings() {
    try {
      const raw = root.localStorage.getItem(KEY);
      if (!raw) return Object.assign({}, DEFAULT_SETTINGS);
      const parsed = JSON.parse(raw);
      const merged = Object.assign({}, DEFAULT_SETTINGS, parsed);
      const timer = Number(merged.timerSeconds);
      merged.timerSeconds = Number.isFinite(timer) && timer >= 1 && timer <= 300 ? Math.round(timer) : 15;
      const pCount = Number(merged.passAndPlayCount);
      merged.passAndPlayCount = Number.isInteger(pCount) && pCount >= 2 && pCount <= 4 ? pCount : 2;
      if (merged.mode !== 'SOLO' && merged.mode !== 'PASS_AND_PLAY' && merged.mode !== 'ONLINE') {
        merged.mode = 'SOLO';
      }
      if (merged.themeMode !== 'LIGHT' && merged.themeMode !== 'DARK' && merged.themeMode !== 'SYSTEM' && merged.themeMode !== 'SAATHVIKA' && merged.themeMode !== 'GOLDEN') {
        merged.themeMode = 'SYSTEM';
      }
      return merged;
    } catch (_) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }

  function saveSettings(settings) {
    try {
      root.localStorage.setItem(KEY, JSON.stringify(settings));
    } catch (_) {
      // Ignore storage quota or private-mode errors
    }
  }

  function recordSoloResult(settings, foundCount, bestStreak, avgFindMs) {
    const next = Object.assign({}, settings);
    if (foundCount > next.bestFoundSolo) next.bestFoundSolo = foundCount;
    if (bestStreak > next.bestStreakSolo) next.bestStreakSolo = bestStreak;
    if (foundCount > 0 && avgFindMs > 0 && (next.bestAvgFindMsSolo === 0 || avgFindMs < next.bestAvgFindMsSolo)) {
      next.bestAvgFindMsSolo = avgFindMs;
    }
    saveSettings(next);
    return next;
  }

  function recordArcadeResult(settings, levelReached, score, bestStreak) {
    const next = Object.assign({}, settings);
    if (levelReached > next.bestArcadeLevel) next.bestArcadeLevel = levelReached;
    if (score > next.bestArcadeScore) next.bestArcadeScore = score;
    if (bestStreak > next.bestStreakSolo) next.bestStreakSolo = bestStreak;
    saveSettings(next);
    return next;
  }

  NJ.Storage = {
    DEFAULT_SETTINGS,
    loadSettings,
    saveSettings,
    recordSoloResult,
    recordArcadeResult
  };
})(typeof window !== 'undefined' ? window : globalThis);
