import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  getDefaultPaths,
  DEFAULT_PIPE,
  DEFAULT_INSPECT_PORT,
  createDefaultConfig,
  loadConfig,
  saveConfig,
  ensureIpcToken,
  readIpcToken,
} from './daemon/config.mjs';
import { sendPipeCommand } from './daemon/ipc-server.mjs';
import { findInspectTarget } from './daemon/inspect-bridge.mjs';
import {
  findInstalledAntigravityExe,
  readAntigravityFuses,
  resolveNodeExecutable,
  ensureWin32InspectShortcuts,
  restoreWin32Shortcuts,
  inspectWin32Shortcuts,
  installScheduledTask,
  inspectScheduledTask,
  uninstallScheduledTask,
  startDaemonDetached,
  probeRunningAntigravityProcesses,
  hasActiveConversationWal,
  buildRelaunchArguments,
  readWin32TaskbarBadgesSetting,
  tokenizeCmdLine,
} from './daemon/win32-persistence.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getArgValue(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return fallback;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function copyDirRecursive(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function checkNodeVersion() {
  const major = parseInt(String(process.versions.node || '0').split('.')[0], 10);
  if (!Number.isFinite(major) || major < 22) {
    throw new Error(`Node.js >= 22.0.0 required; current is ${process.versions.node}`);
  }
  return process.versions.node;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function stopDaemonGracefully(pipeName, pidPath, authToken = '') {
  try {
    await sendPipeCommand(pipeName, { type: 'cmd', action: 'shutdown' }, 1500, authToken);
    await sleep(300);
  } catch {}

  if (pidPath && fs.existsSync(pidPath)) {
    try {
      const pid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10);
      if (pid && pid !== process.pid) {
        try {
          process.kill(pid, 0);
          spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } catch {}
      }
      if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    } catch {}
  }
}

async function runInstall() {
  const nodeVersion = checkNodeVersion();
  const nodeExe = resolveNodeExecutable();
  const paths = getDefaultPaths();
  const ipcToken = ensureIpcToken(paths.tokenPath);
  const port = Number(getArgValue('--port', 9239));
  const badgeMode = getArgValue('--badge-mode', 'overlay');
  const noTask = hasFlag('--no-task');
  const noShortcuts = hasFlag('--no-shortcuts');
  const skipDaemon = hasFlag('--skip-daemon');

  const sourcePluginDir = path.join(__dirname, 'plugin');
  const sourceDaemonDir = path.join(__dirname, 'daemon');
  if (!fs.existsSync(sourcePluginDir) || !fs.existsSync(sourceDaemonDir)) {
    throw new Error('install must be run from the GravityBadge repository directory containing plugin/ and daemon/');
  }

  // Stop existing daemon before overwriting core files
  const existingConfig = loadConfig(paths.configPath);
  await stopDaemonGracefully(existingConfig.pipeName, paths.pidPath, readIpcToken(paths.tokenPath));

  // 1. Install daemon & management files (preserving config.json and state.json)
  fs.mkdirSync(paths.installDir, { recursive: true });
  copyDirRecursive(sourceDaemonDir, path.join(paths.installDir, 'daemon'));
  fs.copyFileSync(path.join(__dirname, 'install.mjs'), path.join(paths.installDir, 'install.mjs'));
  if (fs.existsSync(path.join(__dirname, 'package.json'))) {
    fs.copyFileSync(path.join(__dirname, 'package.json'), path.join(paths.installDir, 'package.json'));
  }

  const nextConfig = fs.existsSync(paths.configPath)
    ? loadConfig(paths.configPath)
    : createDefaultConfig();
  if (nextConfig.pipeName === DEFAULT_PIPE) {
    nextConfig.pipeName = createDefaultConfig().pipeName;
  }
  if (nextConfig.inspectPort === DEFAULT_INSPECT_PORT) {
    nextConfig.inspectPort = createDefaultConfig().inspectPort;
  }
  if (hasFlag('--port')) nextConfig.inspectPort = port;
  if (hasFlag('--badge-mode')) nextConfig.badgeMode = badgeMode;
  if (hasFlag('--fallback-clear-ms')) {
    nextConfig.fallbackClearOnFocusMs = Number(getArgValue('--fallback-clear-ms', 0));
  }
  saveConfig(nextConfig, paths.configPath);

  // 2. Install standard Antigravity plugin
  copyDirRecursive(sourcePluginDir, paths.pluginInstallDir);
  const installedHooksPath = path.join(paths.pluginInstallDir, 'hooks.json');
  const hooksJson = JSON.parse(fs.readFileSync(installedHooksPath, 'utf8'));
  const installedHookScript = path.join(paths.pluginInstallDir, 'bin', 'emit-event.mjs');
  const resolvedCommand = `"${nodeExe}" "${installedHookScript}" --pipe "${nextConfig.pipeName}" --token-file "${paths.tokenPath}"`;
  for (const group of Object.values(hooksJson)) {
    if (!group || typeof group !== 'object') continue;
    for (const key of ['Stop', 'PreInvocation']) {
      if (Array.isArray(group[key])) {
        for (const handler of group[key]) {
          if (handler && typeof handler === 'object') {
            handler.command = resolvedCommand;
          }
        }
      }
    }
  }
  fs.writeFileSync(installedHooksPath, `${JSON.stringify(hooksJson, null, 2)}\n`, 'utf8');

  // 3. Additive Windows shortcut healing
  const shortcutResult = noShortcuts
    ? { ok: true, skipped: true }
    : ensureWin32InspectShortcuts({
        inspectHost: nextConfig.inspectHost,
        inspectPort: nextConfig.inspectPort,
        channel: nextConfig.channel,
        shortcutSigPath: paths.shortcutSigPath,
        force: true,
      });

  // 4. Register Task Scheduler persistence
  const taskResult = noTask
    ? { ok: true, skipped: true }
    : installScheduledTask({ nodeExe, installDir: paths.installDir });

  // 5. Start daemon
  let daemonPid = null;
  let daemonPing = null;
  if (!skipDaemon) {
    daemonPid = startDaemonDetached({ nodeExe, installDir: paths.installDir });
    for (let i = 0; i < 12; i++) {
      await sleep(200);
      try {
        daemonPing = await sendPipeCommand(nextConfig.pipeName, { type: 'cmd', action: 'ping' }, 400, ipcToken);
        if (daemonPing?.ok) break;
      } catch {}
    }
  }

  const procs = probeRunningAntigravityProcesses(nextConfig.channel);
  const inspectTarget = await findInspectTarget(nextConfig.inspectHost, nextConfig.inspectPort, 600);
  const needsRelaunch = procs.length > 0 && !inspectTarget;

  console.log(
    JSON.stringify(
      {
        ok: true,
        nodeVersion,
        nodeExe,
        installDir: paths.installDir,
        pluginInstallDir: paths.pluginInstallDir,
        config: nextConfig,
        shortcuts: shortcutResult,
        scheduledTask: taskResult,
        daemon: { launchedPid: daemonPid, ping: daemonPing },
        antigravityRunningCount: procs.length,
        inspectReachable: Boolean(inspectTarget),
        needsRelaunch,
        relaunchHint: needsRelaunch
          ? `Antigravity is currently running without --inspect. When idle (never mid-conversation), run: "${nodeExe}" "${path.join(paths.installDir, 'install.mjs')}" relaunch`
          : null,
      },
      null,
      2,
    ),
  );
}

async function runUninstall() {
  const paths = getDefaultPaths();
  const cfg = loadConfig(paths.configPath);
  const ipcToken = readIpcToken(paths.tokenPath);

  await stopDaemonGracefully(cfg.pipeName, paths.pidPath, ipcToken);
  const taskResult = uninstallScheduledTask(paths.installDir);
  const shortcutResult = restoreWin32Shortcuts(cfg.channel);

  const removed = { plugin: false, daemon: false };
  if (fs.existsSync(paths.pluginInstallDir)) {
    fs.rmSync(paths.pluginInstallDir, { recursive: true, force: true });
    removed.plugin = true;
  }
  if (fs.existsSync(paths.installDir)) {
    fs.rmSync(paths.installDir, { recursive: true, force: true });
    removed.daemon = true;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        scheduledTask: taskResult,
        shortcuts: shortcutResult,
        removed,
      },
      null,
      2,
    ),
  );
}

async function runStatus() {
  const paths = getDefaultPaths();
  const cfg = loadConfig(paths.configPath);
  const ipcToken = readIpcToken(paths.tokenPath);
  let daemonStatus = null;
  let daemonError = null;
  try {
    daemonStatus = await sendPipeCommand(cfg.pipeName, { type: 'cmd', action: 'status' }, 1200, ipcToken);
  } catch (err) {
    daemonError = String(err);
  }

  const inspectTarget = await findInspectTarget(cfg.inspectHost, cfg.inspectPort, 600);
  console.log(
    JSON.stringify(
      {
        ok: Boolean(daemonStatus?.ok),
        installed: {
          plugin: fs.existsSync(path.join(paths.pluginInstallDir, 'plugin.json')),
          daemon: fs.existsSync(path.join(paths.installDir, 'daemon', 'index.mjs')),
          config: fs.existsSync(paths.configPath),
        },
        scheduledTask: inspectScheduledTask(),
        inspectReachable: Boolean(inspectTarget),
        daemonStatus,
        daemonError,
      },
      null,
      2,
    ),
  );
}

async function runDoctor() {
  const paths = getDefaultPaths();
  const cfg = loadConfig(paths.configPath);
  const ipcToken = readIpcToken(paths.tokenPath);
  const nodeVersion = process.versions.node;
  const nodeOk = parseInt(String(nodeVersion).split('.')[0], 10) >= 22;
  const exePath = findInstalledAntigravityExe(cfg.channel);
  const fuses = exePath ? readAntigravityFuses(exePath) : { found: false, reason: 'exe_not_found' };
  const procs = probeRunningAntigravityProcesses(cfg.channel);
  const shortcuts = inspectWin32Shortcuts(cfg.channel);
  const scheduledTask = inspectScheduledTask();
  const inspectTarget = await findInspectTarget(cfg.inspectHost, cfg.inspectPort, 600);
  const taskbarBadges = readWin32TaskbarBadgesSetting();

  let pipePing = null;
  try {
    pipePing = await sendPipeCommand(cfg.pipeName, { type: 'cmd', action: 'ping' }, 600, ipcToken);
  } catch {}

  console.log(
    JSON.stringify(
      {
        ok: nodeOk && Boolean(fuses.inspectEnabled) && taskbarBadges.enabled,
        node: {
          version: nodeVersion,
          ok: nodeOk,
          resolvedExe: resolveNodeExecutable(),
        },
        antigravity: {
          exePath,
          fuses,
          runningProcesses: procs.map((p) => ({
            pid: p.pid,
            channel: p.channel,
            isGuiMain: p.isGuiMain,
            hasInspectFlag: p.hasInspectFlag,
          })),
          inspectReachable: Boolean(inspectTarget),
        },
        windowsTaskbar: {
          taskbarBadgesEnabled: taskbarBadges.enabled,
          setting: taskbarBadges,
          warning: taskbarBadges.enabled
            ? null
            : 'Windows Taskbar settings -> Taskbar behaviors -> "Show badges on taskbar apps" is currently disabled.',
        },
        installation: {
          pluginInstalled: fs.existsSync(path.join(paths.pluginInstallDir, 'plugin.json')),
          hooksInstalled: fs.existsSync(path.join(paths.pluginInstallDir, 'hooks.json')),
          daemonInstalled: fs.existsSync(path.join(paths.installDir, 'daemon', 'index.mjs')),
          scheduledTask,
          shortcuts: shortcuts.shortcuts,
        },
        daemon: {
          pipeName: cfg.pipeName,
          pipeReachable: Boolean(pipePing?.ok),
          ping: pipePing,
        },
      },
      null,
      2,
    ),
  );
}

async function runRelaunch() {
  const paths = getDefaultPaths();
  const cfg = loadConfig(paths.configPath);
  const force = hasFlag('--force');

  if (!force) {
    const activeWals = hasActiveConversationWal(cfg.channel, 15);
    if (activeWals.length > 0) {
      console.error(
        JSON.stringify(
          {
            ok: false,
            reason: 'active_conversation_detected',
            activeWals,
            hint: 'Wait until the active conversation finishes, or pass --force to relaunch anyway.',
          },
          null,
          2,
        ),
      );
      process.exit(2);
    }
  }

  const procs = probeRunningAntigravityProcesses(cfg.channel);
  const targetExe = procs[0]?.exePath || findInstalledAntigravityExe(cfg.channel);
  if (!targetExe || !fs.existsSync(targetExe)) {
    console.error(JSON.stringify({ ok: false, reason: 'executable_not_found' }, null, 2));
    process.exit(1);
  }

  const shortcuts = inspectWin32Shortcuts(cfg.channel);
  const shortcutExtraArgs = [];
  for (const sc of shortcuts.shortcuts || []) {
    for (const tok of tokenizeCmdLine(sc.arguments || '')) {
      if (!shortcutExtraArgs.includes(tok)) {
        shortcutExtraArgs.push(tok);
      }
    }
  }

  const relaunchArgs = buildRelaunchArguments(
    procs[0]?.cmd || '',
    cfg.inspectHost,
    cfg.inspectPort,
    shortcutExtraArgs,
  );

  for (const proc of procs) {
    const stopPs = `$gp = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue; if ($gp) { [void]$gp.CloseMainWindow(); if (-not $gp.WaitForExit(2000)) { Stop-Process -Id ${proc.pid} -Force -ErrorAction SilentlyContinue } }`;
    spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', stopPs],
      { windowsHide: true, stdio: 'ignore', timeout: 5000 },
    );
  }

  await sleep(300);

  const child = spawn(targetExe, relaunchArgs, {
    cwd: os.homedir(),
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();

  let target = null;
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    target = await findInspectTarget(cfg.inspectHost, cfg.inspectPort, 600);
    if (target) break;
  }

  console.log(
    JSON.stringify(
      {
        ok: Boolean(target),
        exePath: targetExe,
        args: relaunchArgs,
        stoppedPids: procs.map((p) => p.pid),
        launchedPid: child.pid,
        inspectReachable: Boolean(target),
      },
      null,
      2,
    ),
  );
}

async function evaluateInspectOnce(host, port, expression, timeoutMs = 4000) {
  const target = await findInspectTarget(host, port, 800);
  if (!target?.webSocketDebuggerUrl) {
    return { ok: false, error: 'inspect_target_unavailable' };
  }
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('Inspect evaluate timeout'));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    });

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === 1) {
          clearTimeout(timer);
          try { ws.close(); } catch {}
          resolve(msg.result?.result?.value ?? { ok: true });
        }
      } catch (err) {
        clearTimeout(timer);
        try { ws.close(); } catch {}
        reject(err);
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(new Error(err?.message || 'WebSocket error'));
    });
  });
}

async function ensureDaemonStarted(paths, cfg, ipcToken) {
  const daemonEntry = path.join(paths.installDir, 'daemon', 'index.mjs');
  if (!fs.existsSync(daemonEntry)) return false;
  const nodeExe = resolveNodeExecutable();
  startDaemonDetached({ nodeExe, installDir: paths.installDir });
  for (let i = 0; i < 15; i++) {
    await sleep(200);
    try {
      const ping = await sendPipeCommand(cfg.pipeName, { type: 'cmd', action: 'ping' }, 400, ipcToken);
      if (ping?.ok) return true;
    } catch {}
  }
  return false;
}

async function runBadgeCommand(action, extra = {}) {
  const paths = getDefaultPaths();
  const cfg = loadConfig(paths.configPath);
  const ipcToken = readIpcToken(paths.tokenPath);

  try {
    const resp = await sendPipeCommand(
      cfg.pipeName,
      { type: 'cmd', action, ...extra },
      2000,
      ipcToken,
    );
    console.log(JSON.stringify(resp, null, 2));
    return;
  } catch (pipeErr) {
    if (action === 'clear') {
      const clearExpr = `(async () => {
        if (globalThis.__GRAVITYBADGE_BRIDGE__?.applyBadge) {
          return await globalThis.__GRAVITYBADGE_BRIDGE__.applyBadge({ count: 0, text: '', mode: 'both' });
        }
        const e = process.mainModule?.require?.('electron');
        if (!e) return { ok: false, error: 'electron_unavailable' };
        const wins = [
          ...(e.BaseWindow?.getAllWindows?.() || []),
          ...(e.BrowserWindow?.getAllWindows?.() || []),
        ];
        for (const w of wins) {
          if (!w.isDestroyed() && typeof w.setOverlayIcon === 'function') {
            w.setOverlayIcon(null, '');
          }
        }
        return { ok: true, windowCount: wins.length, directClear: true };
      })()`;

      let inspectClear = null;
      try {
        inspectClear = await evaluateInspectOnce(cfg.inspectHost, cfg.inspectPort, clearExpr);
      } catch (err) {
        inspectClear = { ok: false, error: String(err) };
      }

      if (fs.existsSync(paths.statePath)) {
        try {
          fs.writeFileSync(
            paths.statePath,
            `${JSON.stringify({ updatedAt: new Date().toISOString(), unreadSessions: [] }, null, 2)}\n`,
            'utf8',
          );
        } catch {}
      }

      const daemonRestarted = await ensureDaemonStarted(paths, cfg, ipcToken);
      console.log(
        JSON.stringify(
          {
            ok: Boolean(inspectClear?.ok),
            recoveredFromOfflineDaemon: true,
            daemonRestarted,
            inspectClear,
            originalPipeError: String(pipeErr),
          },
          null,
          2,
        ),
      );
      if (!inspectClear?.ok) process.exit(1);
      return;
    }

    if (action === 'test-badge') {
      const started = await ensureDaemonStarted(paths, cfg, ipcToken);
      if (started) {
        for (let i = 0; i < 12; i++) {
          await sleep(250);
          try {
            const st = await sendPipeCommand(cfg.pipeName, { type: 'cmd', action: 'status' }, 800, ipcToken);
            if (st?.bridge?.bridgeInstalled) break;
          } catch {}
        }
        const retryResp = await sendPipeCommand(
          cfg.pipeName,
          { type: 'cmd', action, ...extra },
          2000,
          ipcToken,
        );
        console.log(JSON.stringify(retryResp, null, 2));
        return;
      }
    }

    throw pipeErr;
  }
}

async function main() {
  const cmd = process.argv[2] || 'status';
  if (cmd === 'install') return runInstall();
  if (cmd === 'uninstall') return runUninstall();
  if (cmd === 'status') return runStatus();
  if (cmd === 'doctor') return runDoctor();
  if (cmd === 'relaunch') return runRelaunch();
  if (cmd === 'clear') return runBadgeCommand('clear');
  if (cmd === 'test-badge') {
    const count = Number(process.argv[3] ?? 1);
    return runBadgeCommand('test-badge', { count });
  }
  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
  process.exit(1);
});
