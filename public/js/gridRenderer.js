/* Accessible CSS Grid board renderer (Shuffled Grid mode) */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});

  function createGridRenderer(container, onNodeTap) {
    const buttonMap = new Map();
    let lastCount = 0;
    let lastMode = 'SOLO';

    function applyColumns() {
      if (!lastCount) return;
      const isLandscape = container.clientWidth > container.clientHeight;
      const cols = NJ.BoardGenerator.defaultGridColumns(lastCount, isLandscape);
      const rows = Math.ceil(lastCount / cols);
      container.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
      container.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    }

    function render(nodes, mode) {
      lastCount = nodes.length;
      lastMode = mode;
      buttonMap.clear();
      container.innerHTML = '';
      applyColumns();

      const frag = document.createDocumentFragment();
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'grid-cell';
        btn.textContent = String(node.value);
        btn.setAttribute('aria-label', `Number ${node.value}`);
        btn.dataset.value = String(node.value);
        btn.addEventListener('click', () => onNodeTap(node.value));
        buttonMap.set(node.value, btn);
        frag.appendChild(btn);
      }
      container.appendChild(frag);
      syncStatuses(nodes, mode);
    }

    function syncStatuses(nodes, mode) {
      lastMode = mode || lastMode;
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const btn = buttonMap.get(node.value);
        if (!btn) continue;
        btn.classList.remove(
          'grid-cell--p1',
          'grid-cell--p1-mp',
          'grid-cell--p2',
          'grid-cell--online',
          'grid-cell--online-sq',
          'grid-cell--missed'
        );
        btn.style.removeProperty('--cell-accent');
        btn.style.removeProperty('--cell-soft');
        if (node.status === 'FOUND_P1') {
          btn.classList.add('grid-cell--p1');
          if (lastMode === 'PASS_AND_PLAY') btn.classList.add('grid-cell--p1-mp');
          btn.disabled = true;
        } else if (node.status === 'FOUND_P2') {
          btn.classList.add('grid-cell--p2');
          btn.disabled = true;
        } else if (node.status === 'FOUND_ONLINE') {
          const slot = (node.ownerSlot || 0) % 4;
          btn.classList.add('grid-cell--online');
          if (slot % 2 === 1) btn.classList.add('grid-cell--online-sq');
          btn.style.setProperty('--cell-accent', `var(--slot-${slot})`);
          btn.style.setProperty('--cell-soft', `var(--slot-${slot}-soft)`);
          btn.disabled = true;
        } else if (node.status === 'MISSED_REVEALED') {
          btn.classList.add('grid-cell--missed');
          btn.disabled = true;
        } else {
          btn.disabled = false;
        }
      }
    }

    function flashWrong(value) {
      const btn = buttonMap.get(value);
      if (!btn) return;
      btn.classList.remove('grid-cell--wrong');
      void btn.offsetWidth; // restart keyframe animation cleanly
      btn.classList.add('grid-cell--wrong');
      root.setTimeout(() => btn.classList.remove('grid-cell--wrong'), 400);
    }

    let resizeObserver = null;
    if (typeof root.ResizeObserver === 'function') {
      resizeObserver = new root.ResizeObserver(() => applyColumns());
      resizeObserver.observe(container);
    }
    root.addEventListener('resize', applyColumns);

    function destroy() {
      if (resizeObserver) resizeObserver.disconnect();
      root.removeEventListener('resize', applyColumns);
    }

    return { render, syncStatuses, flashWrong, applyColumns, destroy };
  }

  NJ.createGridRenderer = createGridRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
