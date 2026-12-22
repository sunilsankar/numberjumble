# Changelog

## [1.0.2] - 2026-12-22
### Changed
- Removed macOS targets from release builds (`linux-x86_64`, `linux-arm64`, and `windows-x86_64` binaries published).
- Added Linux `systemd` deployment guide in `README.md`.

## [1.0.1] - 2026-12-22
### Added
- Release workflow binary for Linux ARM64 (`aarch64-unknown-linux-gnu`).

## [1.0.0] - 2026-12-22
### Added
- Single-binary Rust (`axum` + `rust-embed`) server hosting the Number Jumble web app and WebSocket rooms (`/ws/room/{room_code}`).
- Simultaneous Online Room mode for 2–4 players with explicit **Create New Game** / **Join a Room** flows, a Ready-gated Waiting Room, invite links (`?mode=ONLINE&room=CODE`), server-authoritative timers, and race claim arbitration.
- Custom display name inputs across Solo, Pass & Play, and Online Room, plus custom seconds-per-number timer (`1–300s`).
- Dark mode toggle, Web Audio sound effects, and Number Jumble brand logo.
