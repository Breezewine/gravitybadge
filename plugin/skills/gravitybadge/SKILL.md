---
name: gravitybadge
description: Manage and diagnose the GravityBadge Windows taskbar completion badge plugin and daemon (status, doctor, test-badge, clear, relaunch).
---

# GravityBadge Plugin Skill

Use this skill when the user wants to install, inspect, test, clear, upgrade, or troubleshoot **GravityBadge** (the Windows taskbar completion badge for Antigravity).

For a GitHub release deployment, follow the repository-level `AGENT_DEPLOY_PROMPT.md`. Each Windows user installs their own copy. The installer uses a per-user IPC token, named pipe, state directory, and Inspector port.

## Management CLI

The GravityBadge daemon and management CLI live at `~/.gemini/antigravity/gravitybadge/install.mjs` (or in the repository root during local development).

Run commands using the user's Node.js (`>= 22.0.0`) binary:

- **Check daemon & plugin status:**
  ```powershell
  node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" status
  ```
- **Run read-only environment diagnostics (Electron fuses, startup entry, shortcuts, named pipe, Inspector port):**
  ```powershell
  node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" doctor
  ```
- **Test displaying a numeric badge (`1`–`9`, `10` for `9+`, `0` to clear):**
  ```powershell
  node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" test-badge 3
  ```
- **Clear all unread badges and restore the original taskbar icon:**
  ```powershell
  node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" clear
  ```
- **Relaunch Antigravity with `--inspect` when idle (never run `--force` inside an active conversation):**
  Tell the user to run this command once the current conversation is idle:
  ```powershell
  node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" relaunch
  ```
