/* WebSocket room transport for simultaneous online multiplayer */
(function (root) {
  'use strict';
  const NJ = (root.NumberJumble = root.NumberJumble || {});

  function normalizeRoomCode(raw) {
    const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
    return clean.length >= 3 ? clean : '';
  }

  function randomRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 6; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function createOnlineClient(callbacks) {
    let ws = null;
    let currentRoom = '';

    function connect(roomCode, playerName, action) {
      disconnect();
      if (!root.location || root.location.protocol === 'file:') {
        callbacks.onError && callbacks.onError('Online rooms require serving via the web server (http/https).');
        return false;
      }
      if (root.location.hostname && root.location.hostname.endsWith('.github.io')) {
        callbacks.onError && callbacks.onError('Online Rooms require the Rust server binary; Solo and Pass & Play work right here.');
        return false;
      }
      const normalized = normalizeRoomCode(roomCode);
      if (!normalized) {
        callbacks.onError && callbacks.onError('Room code must be 3–24 characters (letters, numbers, - or _).');
        return false;
      }

      const proto = root.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const modeParam = action === 'create' ? '?mode=create' : action === 'join' ? '?mode=join' : '';
      const url = `${proto}//${root.location.host}/ws/room/${encodeURIComponent(normalized)}${modeParam}`;
      const socket = new root.WebSocket(url);
      ws = socket;
      currentRoom = normalized;

      socket.addEventListener('open', () => {
        if (ws !== socket) return;
        send({ type: 'Join', name: playerName });
        callbacks.onOpen && callbacks.onOpen(normalized);
      });

      socket.addEventListener('message', (ev) => {
        if (ws !== socket) return;
        try {
          const msg = JSON.parse(ev.data);
          callbacks.onMessage && callbacks.onMessage(msg);
        } catch (_) {
          // Ignore malformed server payload
        }
      });

      socket.addEventListener('close', () => {
        if (ws !== socket) return;
        ws = null;
        currentRoom = '';
        callbacks.onClose && callbacks.onClose();
      });

      socket.addEventListener('error', () => {
        if (ws !== socket) return;
        callbacks.onError && callbacks.onError('Could not connect to the room.');
      });

      return true;
    }

    function send(payload) {
      if (!ws || ws.readyState !== root.WebSocket.OPEN) return false;
      ws.send(JSON.stringify(payload));
      return true;
    }

    function disconnect() {
      const active = ws;
      ws = null;
      currentRoom = '';
      if (active) {
        try {
          active.close();
        } catch (_) {
          // Ignore already-closed socket
        }
      }
    }

    function isConnected() {
      return Boolean(ws && ws.readyState === root.WebSocket.OPEN);
    }

    function roomCode() {
      return currentRoom;
    }

    return {
      connect,
      send,
      disconnect,
      isConnected,
      roomCode,
      normalizeRoomCode,
      randomRoomCode
    };
  }

  NJ.Online = {
    createOnlineClient,
    normalizeRoomCode,
    randomRoomCode
  };
})(typeof window !== 'undefined' ? window : globalThis);
