/* Zero-asset Web Audio API synthesizer + safe haptic feedback */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});

  let ctx = null;
  let soundEnabled = true;
  let hapticsEnabled = true;

  function ensureContext() {
    if (!soundEnabled) return null;
    try {
      if (!ctx) {
        const AudioCtx = root.AudioContext || root.webkitAudioContext;
        if (!AudioCtx) return null;
        ctx = new AudioCtx();
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return ctx;
    } catch (_) {
      return null;
    }
  }

  function scheduleTone(ac, freq, duration, type, volume, delay, slideTo, attackSec) {
    const now = ac.currentTime + (delay || 0);
    const attack = attackSec !== undefined ? attackSec : 0.004;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo && slideTo > 0) {
      osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume || 0.28, now + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration + 0.025);
  }

  function playTone(freq, duration, type, volume, delay, slideTo, attackSec) {
    const ac = ensureContext();
    if (!ac) return;
    if (ac.state === 'running') {
      scheduleTone(ac, freq, duration, type, volume, delay, slideTo, attackSec);
    } else if (ac.state === 'suspended') {
      ac.resume().then(() => {
        if (soundEnabled && ac.state === 'running') {
          scheduleTone(ac, freq, duration, type, volume, delay, slideTo, attackSec);
        }
      }).catch(() => {});
    }
  }

  function vibrate(pattern) {
    if (!hapticsEnabled) return;
    try {
      if (root.navigator && typeof root.navigator.vibrate === 'function') {
        root.navigator.vibrate(pattern);
      }
    } catch (_) {
      // Unsupported browser
    }
  }

  function setPreferences(sound, haptics) {
    soundEnabled = Boolean(sound);
    hapticsEnabled = Boolean(haptics);
  }

  function unlock() {
    const ac = ensureContext();
    if (!ac) return;
    try {
      // Silent 1-sample buffer ensures strict WebKit/Safari browsers unlock audio inside user gestures.
      const buf = ac.createBuffer(1, 1, 22050);
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.connect(ac.destination);
      src.start(0);
    } catch (_) {}
  }

  function playCorrect(streak) {
    const boost = Math.pow(1.045, Math.min(Math.max((streak || 1) - 1, 0), 8));
    // Crisp tactile click transient followed by a bright rising chime.
    playTone(1850, 0.032, 'triangle', 0.36, 0, 720, 0.002);
    playTone(783.99 * boost, 0.12, 'triangle', 0.28, 0.018, 0, 0.005);
    playTone(1174.66 * boost, 0.16, 'sine', 0.24, 0.06, 0, 0.006);
    vibrate(14);
  }

  function playWrong() {
    // Distinct descending two-note buzz audible on small mobile/laptop speakers.
    playTone(310, 0.10, 'sawtooth', 0.24, 0, 220, 0.004);
    playTone(235, 0.18, 'square', 0.20, 0.09, 150, 0.004);
    vibrate([22, 30, 22]);
  }

  function playTimeout() {
    playTone(440, 0.14, 'triangle', 0.28, 0);
    playTone(329.63, 0.24, 'triangle', 0.28, 0.14);
    vibrate([35, 35, 35]);
  }

  function playTick() {
    playTone(1120, 0.05, 'sine', 0.14, 0);
  }

  function playVictory() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      playTone(freq, idx === 3 ? 0.34 : 0.14, 'triangle', 0.28, idx * 0.095);
    });
    vibrate([20, 40, 20, 40, 35]);
  }

  NJ.Audio = {
    setPreferences,
    unlock,
    playCorrect,
    playWrong,
    playTimeout,
    playTick,
    playVictory
  };
})(typeof window !== 'undefined' ? window : globalThis);
