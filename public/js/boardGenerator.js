/* Deterministic PRNG & board layout generators (Scattered Field, Shuffled Grid, Honeycomb Grid, Chaos Jumble, Number Islands, Classic Circle) */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});

  function normalizeSeed(seedInput) {
    if (typeof seedInput === 'number' && Number.isFinite(seedInput)) {
      return (seedInput >>> 0) || 1;
    }
    const str = String(seedInput || '').trim();
    if (!str) return ((Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0) || 1;
    if (/^\d+$/.test(str)) {
      return (Number(str) >>> 0) || 1;
    }
    // FNV-1a 32-bit hash for text seeds like "FRIDAY-NIGHT"
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0) || 1;
  }

  function mulberry32(seed) {
    let a = normalizeSeed(seed);
    return function next() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(array, rng) {
    const out = array.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function defaultGridColumns(maxNumber, isLandscape) {
    if (maxNumber <= 20) return isLandscape ? 5 : 4;
    if (maxNumber <= 30) return isLandscape ? 6 : 5;
    if (maxNumber <= 45) return isLandscape ? 9 : 5;
    if (maxNumber <= 60) return isLandscape ? 10 : 6;
    if (maxNumber <= 80) return isLandscape ? 10 : 8;
    return 10;
  }

  function isClearOfNodes(placed, nx, ny, minDist, scaleX, scaleY) {
    for (let j = 0; j < placed.length; j++) {
      const dx = (placed[j].nx - nx) * scaleX;
      const dy = (placed[j].ny - ny) * scaleY;
      if (Math.hypot(dx, dy) < minDist) return false;
    }
    return true;
  }

  /**
   * Aspect-aware rejection sampling across [padding, 1 - padding]
   * so numbers fill the rectangular viewport evenly with zero overlap.
   */
  function generateScatteredField(maxNumber, seed, aspectRatio, minDistFactor) {
    const rng = mulberry32(seed);
    const count = Math.max(1, maxNumber);
    const safeAspect = Math.min(2.3, Math.max(0.45, aspectRatio || 0.72));
    const padX = 0.065;
    const padY = 0.06;
    const spanX = 1 - 2 * padX;
    const spanY = 1 - 2 * padY;

    const scaleX = safeAspect >= 1 ? safeAspect : 1;
    const scaleY = safeAspect >= 1 ? 1 : 1 / safeAspect;
    const area = (spanX * scaleX) * (spanY * scaleY);
    let minDist = Math.sqrt(area / count) * (minDistFactor || 0.72);

    const values = shuffle(
      Array.from({ length: count }, (_, i) => i + 1),
      rng
    );
    const placed = [];

    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      let attempts = 0;
      while (true) {
        const nx = padX + rng() * spanX;
        const ny = padY + rng() * spanY;
        if (isClearOfNodes(placed, nx, ny, minDist, scaleX, scaleY) || minDist < 0.015) {
          placed.push({ value, nx, ny, status: 'IDLE' });
          break;
        }
        attempts++;
        if (attempts >= 220) {
          minDist *= 0.94;
          attempts = 0;
        }
      }
    }
    return placed.sort((a, b) => a.value - b.value);
  }

  function generateConstellations(maxNumber, seed, aspectRatio) {
    const rng = mulberry32(seed);
    const count = Math.max(1, maxNumber);
    const safeAspect = Math.min(2.3, Math.max(0.45, aspectRatio || 0.72));
    const padX = 0.065;
    const padY = 0.06;
    const spanX = 1 - 2 * padX;
    const spanY = 1 - 2 * padY;
    const scaleX = safeAspect >= 1 ? safeAspect : 1;
    const scaleY = safeAspect >= 1 ? 1 : 1 / safeAspect;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    const islandCount = Math.min(count, count <= 25 ? 4 : count <= 55 ? 5 : 6);
    const mX = 0.16;
    const mY = 0.16;
    const aSpanX = 1 - 2 * mX;
    const aSpanY = 1 - 2 * mY;
    let anchorMinDist = Math.sqrt((aSpanX * scaleX) * (aSpanY * scaleY) / islandCount) * 0.85;

    const anchors = [];
    for (let k = 0; k < islandCount; k++) {
      let attempts = 0;
      while (true) {
        const ax = mX + rng() * aSpanX;
        const ay = mY + rng() * aSpanY;
        if (isClearOfNodes(anchors, ax, ay, anchorMinDist, scaleX, scaleY) || anchorMinDist < 0.05) {
          anchors.push({ nx: ax, ny: ay });
          break;
        }
        attempts++;
        if (attempts >= 120) {
          anchorMinDist *= 0.94;
          attempts = 0;
        }
      }
    }

    const values = shuffle(Array.from({ length: count }, (_, i) => i + 1), rng);
    const groups = Array.from({ length: islandCount }, () => []);
    for (let i = 0; i < values.length; i++) {
      groups[i % islandCount].push(values[i]);
    }

    const area = (spanX * scaleX) * (spanY * scaleY);
    const minDistStart = Math.sqrt(area / count) * 0.62;
    const maxSpread = Math.max(spanX * scaleX, spanY * scaleY) * 0.45;
    const placed = [];

    for (let k = 0; k < islandCount; k++) {
      const anchor = anchors[k];
      const members = groups[k];
      let spread = minDistStart * Math.sqrt(members.length) * 0.78;
      let minDist = minDistStart;

      for (let i = 0; i < members.length; i++) {
        const value = members[i];
        let attempts = 0;
        while (true) {
          const angle = rng() * Math.PI * 2;
          const r = Math.sqrt(rng()) * spread;
          const nx = clamp(anchor.nx + (r * Math.cos(angle)) / scaleX, padX, 1 - padX);
          const ny = clamp(anchor.ny + (r * Math.sin(angle)) / scaleY, padY, 1 - padY);
          if (isClearOfNodes(placed, nx, ny, minDist, scaleX, scaleY) || minDist < 0.015) {
            placed.push({ value, nx, ny, cluster: k, status: 'IDLE' });
            break;
          }
          attempts++;
          if (attempts >= 45) {
            spread = Math.min(maxSpread, spread * 1.08);
            minDist *= 0.96;
            attempts = 0;
          }
        }
      }
    }
    return placed.sort((a, b) => a.value - b.value);
  }

  function generateChaosJumble(maxNumber, seed, aspectRatio) {
    const nodes = generateScatteredField(maxNumber, seed, aspectRatio, 0.78);
    const rng = mulberry32((normalizeSeed(seed) ^ 0x9e3779b9) >>> 0);
    const maxAngle = (35 * Math.PI) / 180;
    return nodes.map((n) => ({
      value: n.value,
      nx: n.nx,
      ny: n.ny,
      rot: (rng() * 2 - 1) * maxAngle,
      fontScale: 0.84 + rng() * 0.34,
      status: 'IDLE'
    }));
  }

  function generateGridNodes(maxNumber, seed, isLandscape, getCoords) {
    const rng = mulberry32(seed);
    const count = Math.max(1, maxNumber);
    const cols = defaultGridColumns(count, Boolean(isLandscape));
    const rows = Math.ceil(count / cols);
    const values = shuffle(
      Array.from({ length: count }, (_, i) => i + 1),
      rng
    );
    return values.map((value, idx) => {
      const pos = getCoords(Math.floor(idx / cols), idx % cols, cols, rows);
      return { value, nx: pos.nx, ny: pos.ny, status: 'IDLE' };
    });
  }

  function generateShuffledGrid(maxNumber, seed, isLandscape) {
    return generateGridNodes(maxNumber, seed, isLandscape, (row, col, cols, rows) => ({
      nx: (col + 0.5) / cols,
      ny: (row + 0.5) / rows
    }));
  }

  function generateHoneycombGrid(maxNumber, seed, isLandscape) {
    const padX = 0.03;
    const padY = 0.035;
    const spanX = 1 - 2 * padX;
    const spanY = 1 - 2 * padY;
    return generateGridNodes(maxNumber, seed, isLandscape, (row, col, cols, rows) => {
      const cellW = spanX / (cols + (rows > 1 ? 0.5 : 0));
      const cellH = spanY / rows;
      const offset = row % 2 === 1 ? 1.0 : 0.5;
      return {
        nx: padX + (col + offset) * cellW,
        ny: padY + (row + 0.5) * cellH
      };
    });
  }

  function generateClassicCircle(maxNumber, seed) {
    const preset = NJ.CLASSIC_SHEET_1_TO_100 || [];
    if (preset.length >= maxNumber && maxNumber > 0) {
      const subset = preset
        .filter((n) => n.value >= 1 && n.value <= maxNumber)
        .sort((a, b) => a.value - b.value);
      if (subset.length === maxNumber) {
        return subset.map((n) => ({ value: n.value, nx: n.nx, ny: n.ny, status: 'IDLE' }));
      }
    }
    // Procedural circular fallback
    const rng = mulberry32(seed);
    const placed = [];
    let minDist = maxNumber <= 30 ? 0.27 : maxNumber <= 50 ? 0.21 : 0.145;
    for (let value = 1; value <= maxNumber; value++) {
      let attempts = 0;
      while (true) {
        const r = Math.sqrt(rng()) * 0.90;
        const theta = rng() * Math.PI * 2;
        const nx = r * Math.cos(theta);
        const ny = r * Math.sin(theta);
        let ok = true;
        for (let j = 0; j < placed.length; j++) {
          if (Math.hypot(placed[j].nx - nx, placed[j].ny - ny) < minDist) {
            ok = false;
            break;
          }
        }
        if (ok || minDist < 0.04) {
          placed.push({ value, nx, ny, status: 'IDLE' });
          break;
        }
        attempts++;
        if (attempts >= 350) {
          minDist *= 0.94;
          attempts = 0;
        }
      }
    }
    return placed;
  }

  function buildBoard(config, aspectRatio, isLandscape) {
    if (config.layout === 'SHUFFLED_GRID') {
      return generateShuffledGrid(config.maxNumber, config.boardSeed, isLandscape);
    }
    if (config.layout === 'HONEYCOMB_GRID') {
      return generateHoneycombGrid(config.maxNumber, config.boardSeed, isLandscape);
    }
    if (config.layout === 'CHAOS_SCATTER') {
      return generateChaosJumble(config.maxNumber, config.boardSeed, aspectRatio);
    }
    if (config.layout === 'CONSTELLATIONS') {
      return generateConstellations(config.maxNumber, config.boardSeed, aspectRatio);
    }
    if (config.layout === 'CLASSIC_CIRCLE') {
      return generateClassicCircle(config.maxNumber, config.boardSeed);
    }
    return generateScatteredField(config.maxNumber, config.boardSeed, aspectRatio);
  }

  function buildTargetQueue(maxNumber, seed) {
    const rng = mulberry32((normalizeSeed(seed) ^ 0x5deece66) >>> 0);
    return shuffle(
      Array.from({ length: maxNumber }, (_, i) => i + 1),
      rng
    );
  }

  NJ.BoardGenerator = {
    normalizeSeed,
    mulberry32,
    shuffle,
    defaultGridColumns,
    generateScatteredField,
    generateChaosJumble,
    generateConstellations,
    generateShuffledGrid,
    generateHoneycombGrid,
    generateClassicCircle,
    buildBoard,
    buildTargetQueue
  };
})(typeof window !== 'undefined' ? window : globalThis);
