# Webbee Mobile (iOS & Apple Watch)

Standalone Tauri v2 + React + Swift repository for **Webbee Mobile** (`io.imperal.webbee`) — the Imperal Cloud AI OS mobile companion for iPhone, iPad, Dynamic Island (`WebbeeIsland`), and Apple Watch (`WebbeeWatch`).

## Architecture

- **Frontend:** React 19 + TypeScript + Vite 6 + Tailwind CSS v4, sharing only `@imperal/design-tokens` and `@imperal/ui-kit` with the rest of Imperal Cloud.
- **Mobile Shell & Features:**
  - Full-bleed Conversations (1-to-1 with Imperal Panel)
  - Full-duplex Live Conversation voice overlay (hardware AEC, voice barge-in, streaming TTS, playback speed control 1.0x–2.5x)
  - Security & Verification Center (approvals, RFC 8628 device codes, active sessions, live agents)
  - Account-wide cloud BYOLLM, Apps & Settings sheets
- **Rust Core (`src-tauri/`):** iOS-only Tauri v2 backend (`auth`, `chat_files`, `http_proxy`, `keychain`, `mobile_bridge`, `rooms`, `settings_store`).
- **Native Apple Targets (`src-tauri/gen/apple/`):**
  - `webbee-ios_iOS` (`io.imperal.webbee`) — main iOS app + `WebbeeIOSBridge.swift`
  - `WebbeeIsland` (`io.imperal.webbee.WebbeeIsland`) — ActivityKit / Dynamic Island Live Activity extension
  - `WebbeeWatch` (`io.imperal.webbee.watchkitapp`) — watchOS Live Voice companion

## Development & Build

```bash
pnpm install
pnpm typecheck
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml --lib
pnpm ios:build:lib
```
