/* Lightweight confetti celebration overlay honoring prefers-reduced-motion */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});

  function launchConfetti(canvas) {
    if (!canvas) return () => {};
    const reduced = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return () => {};

    const ctx = canvas.getContext('2d');
    const dpr = Math.min(root.devicePixelRatio || 1, 2);
    const w = root.innerWidth;
    const h = root.innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = ['#6366F1', '#10B981', '#F43F5E', '#F59E0B', '#38BDF8'];
    const rng = NJ.BoardGenerator.mulberry32(Date.now());
    const pieces = Array.from({ length: 48 }, (_, i) => ({
      x: rng() * w,
      y: -20 - rng() * 140,
      vx: (rng() - 0.5) * 2.2,
      vy: 2.2 + rng() * 3.0,
      size: 6 + rng() * 6,
      rot: rng() * Math.PI * 2,
      vrot: (rng() - 0.5) * 0.2,
      color: colors[i % colors.length]
    }));

    const start = performance.now();
    const duration = 2600;
    let rafId = null;

    function tick(now) {
      const elapsed = now - start;
      if (elapsed >= duration) {
        ctx.clearRect(0, 0, w, h);
        rafId = null;
        return;
      }
      const alpha = Math.max(0, 1 - Math.max(0, elapsed - 1600) / 1000);
      ctx.clearRect(0, 0, w, h);
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vrot;
        ctx.save();
        ctx.globalAlpha = alpha * 0.9;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size * 0.5, -p.size * 0.3, p.size, p.size * 0.6);
        ctx.restore();
      }
      rafId = root.requestAnimationFrame(tick);
    }

    rafId = root.requestAnimationFrame(tick);
    return function stop() {
      if (rafId !== null) root.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, w, h);
    };
  }

  NJ.launchConfetti = launchConfetti;
})(typeof window !== 'undefined' ? window : globalThis);
