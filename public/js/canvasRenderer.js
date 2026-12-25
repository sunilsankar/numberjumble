/* High-DPI HTML5 Canvas board renderer with pinch/wheel zoom, clamped pan & 48px hit testing */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});

  function createCanvasRenderer(canvas, callbacks) {
    const ctx = canvas.getContext('2d');
    const MAX_HIT_RADIUS_PX = 24; // 48px fingertip diameter in CSS pixels
    const OUTER_PAD_PX = 12;

    let dpr = Math.min(root.devicePixelRatio || 1, 3);
    let width = 0;
    let height = 0;

    let scale = 1;
    let panX = 0;
    let panY = 0;

    let state = {
      nodes: [],
      layout: 'SCATTERED_FIELD',
      mode: 'SOLO',
      wrongFlash: null,   // { value, startTime }
      correctBurst: null, // { value, startTime, player }
      timeoutReveal: false
    };

    let animFrameId = null;
    const pointers = new Map();
    let gestureMoved = false;
    let multiTouchActive = false;
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let dragLastX = 0;
    let dragLastY = 0;
    let downX = 0;
    let downY = 0;
    let lastEmptyTapTime = 0;
    let lastEmptyTapX = 0;
    let lastEmptyTapY = 0;
    let userZoomedOnce = false;

    function getPalette() {
      const styles = root.getComputedStyle(document.documentElement);
      const val = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
      const slotFallbacks = ['#4338ca', '#e11d48', '#059669', '#0284c7'];
      return {
        surface: val('--surface', '#ffffff'),
        border: val('--border', '#e2e8f0'),
        text: val('--text', '#0f172a'),
        indigo: val('--indigo', '#4338ca'),
        emerald: val('--emerald', '#059669'),
        amber: val('--amber', '#d97706'),
        red: val('--red', '#ef4444'),
        p1: val('--emerald', '#059669'),
        slots: slotFallbacks.map((fb, i) => val(`--slot-${i}`, fb))
      };
    }

    function clampPan() {
      if (scale <= 1.01 || width <= 0 || height <= 0) {
        panX = 0;
        panY = 0;
        return;
      }
      const maxX = width * (scale - 1) * 0.5;
      const maxY = height * (scale - 1) * 0.5;
      panX = Math.max(-maxX, Math.min(maxX, panX));
      panY = Math.max(-maxY, Math.min(maxY, panY));
    }

    function notifyZoom() {
      const zoomed = scale > 1.02;
      if (zoomed && !userZoomedOnce) {
        userZoomedOnce = true;
        callbacks.onFirstZoom && callbacks.onFirstZoom();
      }
      callbacks.onZoomChange && callbacks.onZoomChange(zoomed);
    }

    function resetZoom() {
      scale = 1;
      panX = 0;
      panY = 0;
      notifyZoom();
      draw();
    }

    function resize() {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      dpr = Math.min(root.devicePixelRatio || 1, 3);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      clampPan();
      callbacks.onAspectRatio && callbacks.onAspectRatio(width / height);
      draw();
    }

    function mapNodeToScreen(node) {
      const cx = width * 0.5;
      const cy = height * 0.5;
      let bx;
      let by;
      if (state.layout === 'CLASSIC_CIRCLE') {
        const radius = Math.min(width, height) * 0.5 - OUTER_PAD_PX;
        bx = cx + node.nx * radius;
        by = cy + node.ny * radius;
      } else {
        const boxW = Math.max(1, width - OUTER_PAD_PX * 2);
        const boxH = Math.max(1, height - OUTER_PAD_PX * 2);
        bx = OUTER_PAD_PX + node.nx * boxW;
        by = OUTER_PAD_PX + node.ny * boxH;
      }
      return {
        x: (bx - cx) * scale + cx + panX,
        y: (by - cy) * scale + cy + panY
      };
    }

    function findHit(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const tx = clientX - rect.left;
      const ty = clientY - rect.top;
      let best = null;
      let bestDist = MAX_HIT_RADIUS_PX;

      for (let i = 0; i < state.nodes.length; i++) {
        const node = state.nodes[i];
        if (node.status !== 'IDLE') continue;
        const pos = mapNodeToScreen(node);
        const d = Math.hypot(tx - pos.x, ty - pos.y);
        if (d <= bestDist) {
          bestDist = d;
          best = node;
        }
      }
      return { hit: best, x: tx, y: ty };
    }

    function drawPolygon(cx, cy, radius, sides, rotation) {
      ctx.beginPath();
      for (let i = 0; i < sides; i++) {
        const angle = (rotation || 0) + (i * Math.PI * 2) / sides;
        const px = cx + Math.cos(angle) * radius;
        const py = cy + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    }

    function drawRoundedRect(x, y, w, h, r) {
      const rr = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + w, y, x + w, y + h, rr);
      ctx.arcTo(x + w, y + h, x, y + h, rr);
      ctx.arcTo(x, y + h, x, y, rr);
      ctx.arcTo(x, y, x + w, y, rr);
      ctx.closePath();
    }

    function computeHoneycombHexRadius(nodes, boxW, boxH, currentScale) {
      if (!nodes || nodes.length === 0) return 24;
      const ys = [];
      for (let i = 0; i < nodes.length; i++) {
        const ny = nodes[i].ny;
        if (!ys.some((v) => Math.abs(v - ny) < 1e-4)) ys.push(ny);
      }
      ys.sort((a, b) => a - b);
      let minDy = 1;
      for (let k = 1; k < ys.length; k++) {
        minDy = Math.min(minDy, ys[k] - ys[k - 1]);
      }
      const firstRowY = ys[0];
      const rowXs = [];
      for (let i = 0; i < nodes.length; i++) {
        if (Math.abs(nodes[i].ny - firstRowY) < 1e-4) rowXs.push(nodes[i].nx);
      }
      rowXs.sort((a, b) => a - b);
      let minDx = 1;
      for (let k = 1; k < rowXs.length; k++) {
        minDx = Math.min(minDx, rowXs[k] - rowXs[k - 1]);
      }
      const sx = minDx * boxW * currentScale;
      const sy = minDy * boxH * currentScale;
      return Math.min(sx * 0.52, sy * 0.60, Math.min(boxW, boxH) * 0.14 * currentScale);
    }

    function drawConstellations(nodes, pal, markerRadius) {
      const clusters = new Map();
      for (let i = 0; i < nodes.length; i++) {
        const key = nodes[i].cluster || 0;
        const pt = mapNodeToScreen(nodes[i]);
        if (!clusters.has(key)) clusters.set(key, []);
        clusters.get(key).push(pt);
      }

      const padBoxW = Math.max(1, width - OUTER_PAD_PX * 2) * scale;
      const padBoxH = Math.max(1, height - OUTER_PAD_PX * 2) * scale;
      ctx.save();
      drawRoundedRect(width * 0.5 - padBoxW * 0.5 + panX, height * 0.5 - padBoxH * 0.5 + panY, padBoxW, padBoxH, 24);
      ctx.clip();

      clusters.forEach((pts) => {
        if (!pts.length) return;
        let sx = 0;
        let sy = 0;
        for (let i = 0; i < pts.length; i++) {
          sx += pts[i].x;
          sy += pts[i].y;
        }
        const gx = sx / pts.length;
        const gy = sy / pts.length;
        let maxR = markerRadius;
        for (let i = 0; i < pts.length; i++) {
          maxR = Math.max(maxR, Math.hypot(pts[i].x - gx, pts[i].y - gy));
        }

        ctx.beginPath();
        ctx.arc(gx, gy, maxR + markerRadius * 1.15, 0, Math.PI * 2);
        ctx.fillStyle = pal.indigo;
        ctx.globalAlpha = 0.055;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.globalAlpha = 0.7;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Connect island points via Prim's MST so constellation lines never tangle.
        if (pts.length > 1) {
          const inTree = new Array(pts.length).fill(false);
          inTree[0] = true;
          ctx.beginPath();
          for (let edges = 0; edges < pts.length - 1; edges++) {
            let bestA = 0;
            let bestB = 0;
            let bestDist = Infinity;
            for (let a = 0; a < pts.length; a++) {
              if (!inTree[a]) continue;
              for (let b = 0; b < pts.length; b++) {
                if (inTree[b]) continue;
                const d = Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y);
                if (d < bestDist) {
                  bestDist = d;
                  bestA = a;
                  bestB = b;
                }
              }
            }
            inTree[bestB] = true;
            ctx.moveTo(pts[bestA].x, pts[bestA].y);
            ctx.lineTo(pts[bestB].x, pts[bestB].y);
          }
          ctx.strokeStyle = pal.indigo;
          ctx.globalAlpha = 0.24;
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
      });

      ctx.restore();
    }

    function draw(nowTs) {
      if (width <= 0 || height <= 0) return;
      const now = nowTs || performance.now();
      const pal = getPalette();

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.5;

      // Playfield background & border
      if (state.layout === 'CLASSIC_CIRCLE') {
        const radius = (Math.min(width, height) * 0.5 - OUTER_PAD_PX) * scale;
        ctx.beginPath();
        ctx.arc(cx + panX, cy + panY, radius, 0, Math.PI * 2);
        ctx.fillStyle = pal.surface;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = pal.indigo;
        ctx.globalAlpha = 0.72;
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else {
        const boxW = Math.max(1, width - OUTER_PAD_PX * 2) * scale;
        const boxH = Math.max(1, height - OUTER_PAD_PX * 2) * scale;
        drawRoundedRect(cx - boxW * 0.5 + panX, cy - boxH * 0.5 + panY, boxW, boxH, 24);
        ctx.fillStyle = pal.surface;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = pal.border;
        ctx.stroke();
      }

      const count = state.nodes.length;
      const isHoneycomb = state.layout === 'HONEYCOMB_GRID';
      const boxW = Math.max(1, width - OUTER_PAD_PX * 2);
      const boxH = Math.max(1, height - OUTER_PAD_PX * 2);
      const honeycombHexR = isHoneycomb ? computeHoneycombHexRadius(state.nodes, boxW, boxH, scale) : 0;
      const countBoost = count <= 30 ? 1.4 : count <= 50 ? 1.18 : 1;
      const rawFontPx = Math.max(13, Math.min(44, Math.min(width, height) * 0.044 * countBoost * scale));
      const baseFontPx = isHoneycomb ? Math.max(12, Math.min(rawFontPx, honeycombHexR * 0.92)) : rawFontPx;
      const markerRadius = isHoneycomb ? Math.min(baseFontPx * 0.92, honeycombHexR * 0.78) : baseFontPx * 0.92;

      ctx.font = `800 ${baseFontPx.toFixed(1)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      let needsMoreFrames = state.timeoutReveal;

      // Wrong flash timing
      let wrongProg = 0;
      if (state.wrongFlash) {
        const elapsed = now - state.wrongFlash.startTime;
        if (elapsed < 420) {
          wrongProg = 1 - elapsed / 420;
          needsMoreFrames = true;
        }
      }

      // Correct burst timing
      let burstProg = 0;
      if (state.correctBurst) {
        const elapsed = now - state.correctBurst.startTime;
        if (elapsed < 380) {
          burstProg = elapsed / 380;
          needsMoreFrames = true;
        }
      }

      const pulsePhase = state.timeoutReveal ? 0.5 + 0.5 * Math.sin(now / 140) : 1;

      if (state.layout === 'CONSTELLATIONS' && count > 0) {
        drawConstellations(state.nodes, pal, markerRadius);
      }

      for (let i = 0; i < count; i++) {
        const node = state.nodes[i];
        let { x, y } = mapNodeToScreen(node);
        const nodeScale = node.fontScale || 1;
        const nodeFontPx = baseFontPx * nodeScale;
        const nodeMarkerR = markerRadius * nodeScale;

        if (isHoneycomb) {
          drawPolygon(x, y, honeycombHexR, 6, -Math.PI / 2);
          ctx.fillStyle = pal.border;
          ctx.globalAlpha = 0.2;
          ctx.fill();
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 1.25;
          ctx.strokeStyle = pal.border;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        const isWrong = wrongProg > 0 && state.wrongFlash && state.wrongFlash.value === node.value;
        if (isWrong) {
          x += Math.sin(wrongProg * Math.PI * 5) * 6 * wrongProg;
          ctx.beginPath();
          ctx.arc(x, y, nodeMarkerR * 1.15, 0, Math.PI * 2);
          ctx.fillStyle = pal.red;
          ctx.globalAlpha = 0.25 * wrongProg;
          ctx.fill();
          ctx.globalAlpha = 1;
        }

        if (burstProg > 0 && state.correctBurst && state.correctBurst.value === node.value) {
          const burstColor = state.correctBurst.slot !== undefined
            ? pal.slots[state.correctBurst.slot % pal.slots.length]
            : pal.p1;
          ctx.beginPath();
          ctx.arc(x, y, nodeMarkerR * (1 + burstProg * 1.1), 0, Math.PI * 2);
          ctx.strokeStyle = burstColor;
          ctx.lineWidth = 3;
          ctx.globalAlpha = (1 - burstProg) * 0.65;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        const slotIdx = node.ownerSlot || 0;
        const slotColor = pal.slots[slotIdx % pal.slots.length];

        if (node.status === 'FOUND_P1') {
          ctx.beginPath();
          ctx.arc(x, y, nodeMarkerR, 0, Math.PI * 2);
          ctx.fillStyle = pal.p1;
          ctx.globalAlpha = 0.14;
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = pal.p1;
          ctx.stroke();
        } else if (node.status === 'FOUND_SLOT') {
          const shape = slotIdx % 4;
          if (shape === 1) {
            const half = nodeMarkerR * 0.94;
            drawRoundedRect(x - half, y - half, half * 2, half * 2, 6);
          } else if (shape === 2) {
            // Upward triangle shifted down slightly so digits sit comfortably in the wide middle.
            drawPolygon(x, y + nodeMarkerR * 0.22, nodeMarkerR * 1.56, 3, -Math.PI / 2);
          } else if (shape === 3) {
            drawPolygon(x, y, nodeMarkerR * 1.14, 6, 0);
          } else {
            ctx.beginPath();
            ctx.arc(x, y, nodeMarkerR, 0, Math.PI * 2);
          }
          ctx.fillStyle = slotColor;
          ctx.globalAlpha = 0.22;
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.lineWidth = 2.6;
          ctx.strokeStyle = slotColor;
          ctx.stroke();
        } else if (node.status === 'MISSED_REVEALED') {
          const r = nodeMarkerR * (1.04 + 0.16 * pulsePhase);
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = pal.amber;
          ctx.globalAlpha = 0.14 + 0.14 * pulsePhase;
          ctx.fill();
          ctx.globalAlpha = 0.5 + 0.5 * pulsePhase;
          ctx.lineWidth = 2.6;
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = pal.amber;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }

        if (isWrong) {
          ctx.fillStyle = pal.red;
        } else if (node.status === 'FOUND_P1') {
          ctx.fillStyle = pal.p1;
        } else if (node.status === 'FOUND_SLOT') {
          ctx.fillStyle = slotColor;
        } else if (node.status === 'MISSED_REVEALED') {
          ctx.fillStyle = pal.amber;
        } else {
          ctx.fillStyle = pal.text;
        }
        if (node.fontScale) {
          ctx.font = `800 ${nodeFontPx.toFixed(1)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
        }
        if (node.rot) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(node.rot);
          ctx.fillText(String(node.value), 0, nodeFontPx * 0.04);
          ctx.restore();
        } else {
          ctx.fillText(String(node.value), x, y + nodeFontPx * 0.04);
        }
      }

      ctx.restore();

      if (needsMoreFrames) {
        scheduleFrame();
      } else {
        animFrameId = null;
      }
    }

    function scheduleFrame() {
      if (animFrameId !== null) return;
      animFrameId = root.requestAnimationFrame((ts) => {
        animFrameId = null;
        draw(ts);
      });
    }

    function setState(next) {
      state = Object.assign({}, state, next);
      draw();
    }

    function onPointerDown(e) {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        gestureMoved = false;
        multiTouchActive = false;
        downX = e.clientX;
        downY = e.clientY;
        dragLastX = e.clientX;
        dragLastY = e.clientY;
      } else if (pointers.size === 2) {
        multiTouchActive = true;
        const pts = Array.from(pointers.values());
        pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        pinchStartScale = scale;
      }
    }

    function onPointerMove(e) {
      if (!pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        const nextScale = Math.max(1, Math.min(3.2, pinchStartScale * (dist / pinchStartDist)));
        if (Math.abs(nextScale - scale) > 0.005) {
          scale = nextScale;
          clampPan();
          notifyZoom();
          draw();
        }
        return;
      }

      if (pointers.size === 1) {
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8) {
          gestureMoved = true;
        }
        if (scale > 1.02 && gestureMoved) {
          panX += e.clientX - dragLastX;
          panY += e.clientY - dragLastY;
          dragLastX = e.clientX;
          dragLastY = e.clientY;
          clampPan();
          draw();
        } else if (prev) {
          dragLastX = e.clientX;
          dragLastY = e.clientY;
        }
      }
    }

    function onPointerUp(e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);

      if (!multiTouchActive && !gestureMoved && pointers.size === 0) {
        const result = findHit(e.clientX, e.clientY);
        if (result.hit) {
          lastEmptyTapTime = 0;
          callbacks.onNodeTap && callbacks.onNodeTap(result.hit.value);
        } else {
          // Double-tap on empty space resets zoom without interfering with fast taps on numbers
          const now = performance.now();
          if (scale > 1.02 && now - lastEmptyTapTime < 300 && Math.hypot(result.x - lastEmptyTapX, result.y - lastEmptyTapY) < 32) {
            resetZoom();
            lastEmptyTapTime = 0;
          } else {
            lastEmptyTapTime = now;
            lastEmptyTapX = result.x;
            lastEmptyTapY = result.y;
          }
        }
      }
      if (pointers.size === 0) {
        multiTouchActive = false;
      }
    }

    function onWheel(e) {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left - width * 0.5;
      const my = e.clientY - rect.top - height * 0.5;
      const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
      const nextScale = Math.max(1, Math.min(3.2, scale * factor));
      if (nextScale !== scale) {
        const ratio = nextScale / scale;
        panX = mx - (mx - panX) * ratio;
        panY = my - (my - panY) * ratio;
        scale = nextScale;
        clampPan();
        notifyZoom();
        draw();
      }
    }

    function onDblClick(e) {
      if (scale > 1.02) {
        const res = findHit(e.clientX, e.clientY);
        if (!res.hit) resetZoom();
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDblClick);

    let resizeObserver = null;
    if (typeof root.ResizeObserver === 'function') {
      resizeObserver = new root.ResizeObserver(() => resize());
      resizeObserver.observe(canvas);
    }
    root.addEventListener('resize', resize);

    function destroy() {
      if (animFrameId !== null) root.cancelAnimationFrame(animFrameId);
      if (resizeObserver) resizeObserver.disconnect();
      root.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDblClick);
    }

    return { resize, setState, resetZoom, draw, destroy };
  }

  NJ.createCanvasRenderer = createCanvasRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
