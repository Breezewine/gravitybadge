---
name: gravitybadge
description: Deploy, verify, upgrade, or uninstall GravityBadge — the standalone Windows taskbar completion badge plugin and daemon for Google Antigravity (v0.1.0).
---

# GravityBadge Agent Deployment Guide (`v0.1.0`)

Repository: `https://github.com/Breezewine/gravitybadge`

## Scope

- Platform: Windows 10 / 11, Node.js `>= 22.0.0`, Google Antigravity Desktop (`2.34.0+`).
- Installs only under the current user profile (`~/.gemini/antigravity/gravitybadge/` and `~/.gemini/config/plugins/gravitybadge/`).
- Never modifies `app.asar`, never reads conversation content or credentials, and never force-relaunches Antigravity mid-conversation.

## Installation

Check Node.js first:

```powershell
node --version
```

### Option A: Windows Setup EXE

Download `gravitybadge-v0.1.0-setup.exe` from `https://github.com/Breezewine/gravitybadge/releases` and run it for the current user.

### Option B: ZIP Release

`gravitybadge-v0.1.0.zip` already contains the top-level `gravitybadge-v0.1.0/` folder:

```powershell
Expand-Archive .\gravitybadge-v0.1.0.zip -DestinationPath . -Force
Set-Location .\gravitybadge-v0.1.0
node install.mjs doctor
node install.mjs install
```

### Option C: Git Clone

```powershell
git clone https://github.com/Breezewine/gravitybadge.git
Set-Location gravitybadge
node install.mjs doctor
node install.mjs install
```

> If `node` is not in the system `PATH`, run with the full path to `node.exe` (`>= 22.0.0`); `install.mjs install` records that path automatically in `hooks.json` and the logon startup script.

## Handling `needsRelaunch`

If install output reports `needsRelaunch: true`:

- When running inside an active Antigravity conversation, **do not** run `relaunch --force`. Ask the user to run this command once idle:

```powershell
node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" relaunch
```

## Verification & Removal

```powershell
node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" status
node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" doctor
node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" test-badge 3
node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" clear
```

To uninstall cleanly:

```powershell
node "$HOME\.gemini\antigravity\gravitybadge\install.mjs" uninstall
```
