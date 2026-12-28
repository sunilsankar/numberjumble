# Changelog

## [3.0.0] - 2026-12-28
### Added
- **Theme Picker Icon & Modal:** Added a Sparkles theme-selector icon (`#btn-theme-picker` / `#btn-theme-picker-game`) in the Home toolbar and Game HUD with swatch cards to switch between **Default**, **Saathvika**, and **Golden** themes (`localStorage` persisted, live `<canvas>` redraws, `Escape`/backdrop close).
- **Saathvika Theme:** Vibrant sky-blue → indigo → magenta gradient header, pastel lavender-pink surfaces, glossy magenta-to-purple active chips, and a cyan-indigo-magenta **Start Game** button.
- **Golden Theme:** Brushed platinum-silver cards and surfaces paired with dark slate headers, metallic gold titles (`#fde68a`), gleaming gold active chips, burnished bronze-gold **Start Game** CTA, subtle golden sparkle accents, and animated shimmer sweep (paused under `prefers-reduced-motion`).

### Changed
- Scoped Dark Mode exclusively to the **Default** theme: `#btn-theme` / `#btn-theme-game` and OS dark-mode media overrides are automatically disabled when **Saathvika** or **Golden** is active.

## [2.1.0] - 2026-12-28
### Added
- **Online Handicap Matches:** Relaxed **Teams** mode to support **2v1**, **3v1**, **2v2**, and **1v1** splits alongside a configurable **Late-Start Handicap** (`Off`, `+5`, `+10`, `+15`, or custom points) from both Home setup and the Waiting Room, complete with a blurred waiting curtain and live score unlock threshold.
- **Opt-In Activity Logging:** Added structured JSON-lines activity logging with client IP resolution (`page_visit`, `player_login`, `local_match_start`, and WebSocket multiplayer lifecycle events), disabled by default and enabled via CLI flags (`--log`, `--enable-logging`, `--log-path`) or environment variables (`ENABLE_LOGGING`, `LOG_PATH`, `TRUST_PROXY`).

### Changed
- Documented Docker, `systemd`, and reverse-proxy logging configuration in `README.md` (`Dockerfile` logging also disabled by default).

## [2.0.1] - 2026-12-26
### Changed
- **Colorful UI Refresh:** Added multi-hue screen gradients, rainbow top bars on the Setup card and HUD, per-section setup accents (`Indigo`, `Sky`, `Emerald`, `Amber`, `Rose`) with light/dark text contrast tokens, tinted toolbar icons, gradient timer/navigation buttons, and an emerald-to-sky **Start Game** button.
- Added the live GitHub Pages static web demo URL (`https://sunilsankar.github.io/numberjumble/`) to `README.md`.

## [2.0.0] - 2026-12-26
### Added
- **Online Teams (2v2):** 4-player team mode (`2` players per team) in Online Rooms where each team shares one color/shape (**Team Indigo Circle** vs **Team Rose Square**), balances rosters in the waiting room (`SetTeamMode` / `SetTeam`), tracks combined scores in the HUD, and ranks final match outcomes team-wise (`Engine.resolveTeamOutcome`) with teammate breakdowns.
- **GitHub Pages Release Deploy:** Added a `pages` job to `.github/workflows/release.yml` publishing static `public/` assets (`Solo`, `Solo Arcade`, and `Pass & Play`) alongside binary releases, plus a static-host guard message for Online Rooms on `*.github.io`.

### Changed
- Enlarged **Back** and **Home** navigation buttons (`46–54px`) across the Game HUD, Waiting Room, Pause modal, and Results screen.
- Updated Web Audio feedback with a snappy percussive click + rising chime on correct answers and a distinct descending two-tone buzz on wrong answers.

### Fixed
- Fixed `.chip--active` specificity (`0,2,0`) so selected chips (**Free-for-All**, **Teams (2v2)**, and all setting buttons) stay highlighted when hovered or tapped, and brightened dark-mode `--indigo-soft` contrast.

## [1.2.0] - 2026-12-25
### Added
- **4-Player Pass & Play & Slot Markers:** Expanded Pass & Play to 2–4 players with distinct slot colors and shapes (`Indigo Circle`, `Rose Square`, `Emerald Triangle`, `Sky Hexagon`) marked on found board numbers, the active `FIND` target pill, HUD score chips, and the turn handoff modal.
- **New Board Layouts:** Added **Honeycomb Grid** (`HONEYCOMB_GRID`), **Number Islands** (`CONSTELLATIONS`), and **Chaos Jumble** (`CHAOS_SCATTER`) across local and Online Room modes.

### Changed
- Automatically uppercases characters typed or pasted in the Join Room code input.

### Fixed
- Fixed CSS cascade order on Shuffled Grid so claimed slot colors and shapes render on found grid cells, and lengthened the Pass & Play handoff beat (`600ms`) so newly claimed marks stay visible before masking.

## [1.1.0] - 2026-12-23
### Added
- **Solo Arcade (6 Levels):** Escalating solo challenge from Level 1 (`1–20`, `14s`) up to Level 6 (`1–100`, `6s`) with 3 lives, `-2s`/`-3s` mis-tap penalties, speed/streak scoring, perfect-level bonus lives, and high-score tracking.
- Home screen footer with version, author (`Sunil Sankar`), and GitHub link, plus custom PNG favicon (`public/assets/favicon.png`).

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
