import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  getDefaultPaths,
  loadConfig,
  appendDaemonLog,
  ensureIpcToken,
} from './config.mjs';
import { UnreadStateMachine } from './state-machine.mjs';
import { startCancelWatcher } from './cancel-watcher.mjs';
import { InspectBridge } from './inspect-bridge.mjs';
import { createIpcServer, sendPipeCommand } from './ipc-server.mjs';
import { detectSubagentFromDisk, isSubagentMetadata } from './subagent-detector.mjs';
import { ensureWin32InspectShortcuts } from './win32-persistence.mjs';

function getCliArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return fallback;
}

export async function runDaemon(options = {}) {
  const paths = getDefaultPaths();
  const configPath = options.configPath || getCliArg('--config', paths.configPath);
  const config = loadConfig(configPath);
  if (options.pipeName || getCliArg('--pipe')) {
    config.pipeName = options.pipeName || getCliArg('--pipe');
  }
  if (options.inspectPort || getCliArg('--inspect-port')) {
    config.inspectPort = Number(options.inspectPort || getCliArg('--inspect-port'));
  }

  const statePath = options.statePath || paths.statePath;
  const logPath = options.logPath || paths.logPath;
  const pidPath = options.pidPath || paths.pidPath;
  const lsLogPath = options.lsLogPath !== undefined ? options.lsLogPath : paths.lsLogPath;
  const ipcToken = options.authToken ?? ensureIpcToken(options.tokenPath || paths.tokenPath);

  const log = (msg) => appendDaemonLog(msg, logPath);
  const startedAt = Date.now();

  const sm = new UnreadStateMachine({
    countErrors: config.countErrors,
    clearMode: config.clearMode,
  });
  sm.loadFromDisk(statePath);

  const detectSubagentOptions = options.conversationsDirs
    ? { conversationsDirs: options.conversationsDirs }
    : {};

  if (!options.disableSubagentLookup) {
    let pruned = 0;
    for (const session of sm.getSnapshot().unreadSessions) {
      if (await detectSubagentFromDisk(session.conversationId, detectSubagentOptions)) {
        if (sm.clearConversation(session.conversationId)) {
          pruned += 1;
        }
      }
    }
    if (pruned > 0) {
      sm.saveToDisk(statePath);
      log(`Pruned ${pruned} subagent session(s) on startup -> count=${sm.getCount()}`);
    }
  }

  let bridge;
  let focusFallbackTimer = null;
  const clearFocusFallbackTimer = () => {
    if (focusFallbackTimer) {
      clearTimeout(focusFallbackTimer);
      focusFallbackTimer = null;
    }
  };

  async function syncBadgeAndPersist() {
    sm.saveToDisk(statePath);
    const count = sm.getCount();
    await bridge.applyBadge(count, config.badgeMode);
  }

  async function handleWindowState(msg) {
    const changed = sm.handleWindowFocus({
      focused: Boolean(msg.focused),
      activeConversationId: msg.activeConversationId ?? null,
    });

    clearFocusFallbackTimer();
    if (
      msg.focused &&
      !msg.activeConversationId &&
      config.clearMode === 'conversation' &&
      config.fallbackClearOnFocusMs > 0 &&
      sm.testOverrideCount === null &&
      sm.getCount() > 0
    ) {
      focusFallbackTimer = setTimeout(async () => {
        if (sm.windowFocused && !sm.activeConversationId && sm.clearAll()) {
          log(`Event FocusFallback -> count=${sm.getCount()}`);
          await syncBadgeAndPersist();
        }
      }, config.fallbackClearOnFocusMs);
      if (typeof focusFallbackTimer.unref === 'function') {
        focusFallbackTimer.unref();
      }
    }

    if (changed) {
      log(
        `Event Focus active=${String(msg.activeConversationId || '').slice(0, 8) || 'none'} -> count=${sm.getCount()}`,
      );
      await syncBadgeAndPersist();
    }
  }

  bridge = new InspectBridge({
    inspectHost: config.inspectHost,
    inspectPort: config.inspectPort,
    pipeName: config.pipeName,
    onLog: log,
    onWindowState: handleWindowState,
  });
  bridge.pendingBadge = { count: sm.getCount(), mode: config.badgeMode };

  const ipc = createIpcServer({
    pipeName: config.pipeName,
    authToken: ipcToken,
    async onHookEvent(msg) {
      const eventName = msg.hookEventName || msg.payload?.hookEventName || 'Stop';
      const convShort = String(msg.payload?.conversationId || '').slice(0, 8);
      let changed = false;
      if (eventName === 'PreInvocation') {
        changed = sm.handlePreInvocation(msg.payload);
      } else {
        const payload = msg.payload && typeof msg.payload === 'object' ? { ...msg.payload } : {};
        const reason = String(payload.terminationReason || '');
        const maybeCountable =
          payload.fullyIdle === true &&
          (reason === 'NO_TOOL_CALL' ||
            (config.countErrors && (reason === 'ERROR' || reason === 'MAX_INVOCATIONS')));
        const hasPositiveRoot =
          typeof payload.rootConversationId === 'string' &&
          payload.rootConversationId.trim() !== '' &&
          payload.rootConversationId.trim() === String(payload.conversationId || '').trim() &&
          !payload.parentConversationId;

        let isSubagent = isSubagentMetadata(payload);
        if (!isSubagent && !hasPositiveRoot && maybeCountable && !options.disableSubagentLookup) {
          isSubagent = await detectSubagentFromDisk(payload.conversationId, detectSubagentOptions);
          if (isSubagent) {
            payload.isSubagent = true;
          }
        }
        if (isSubagent) {
          log(`Ignored subagent Stop conv=${convShort} reason=${reason || '-'}`);
          return;
        }

        if (
          payload.fullyIdle === true &&
          payload.terminationReason === 'NO_TOOL_CALL' &&
          bridge.connected &&
          bridge.bridgeInstalled
        ) {
          try {
            await bridge.refreshRemoteStatus();
            if (bridge.lastRemoteStatus) {
              sm.windowFocused = Boolean(bridge.lastRemoteStatus.focused);
              sm.activeConversationId = bridge.lastRemoteStatus.activeConversationId ?? null;
            }
          } catch {}
        }
        changed = sm.handleStop(payload);
      }
      if (changed) {
        log(
          `Event ${eventName} conv=${convShort} reason=${msg.payload?.terminationReason || '-'} idle=${msg.payload?.fullyIdle} -> count=${sm.getCount()}`,
        );
        await syncBadgeAndPersist();
      }
    },
    onWindowState: handleWindowState,
    async onCommand(msg) {
      const action = msg.action;
      if (action === 'ping') {
        return {
          ok: true,
          pid: process.pid,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        };
      }
      if (action === 'status') {
        await bridge.refreshRemoteStatus();
        return {
          ok: true,
          pid: process.pid,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          config,
          state: sm.getSnapshot(),
          bridge: bridge.getStatus(),
        };
      }
      if (action === 'clear') {
        const changed = msg.conversationId
          ? sm.clearConversation(msg.conversationId)
          : sm.clearAll();
        if (changed) {
          await syncBadgeAndPersist();
        } else {
          await bridge.applyBadge(sm.getCount(), config.badgeMode);
        }
        return { ok: true, state: sm.getSnapshot() };
      }
      if (action === 'test-badge') {
        const count = sm.setTestCount(msg.count ?? 1);
        const applyRes = await bridge.applyBadge(count, msg.mode || config.badgeMode);
        return { ok: true, count, badgeText: sm.getBadgeText(), applyRes };
      }
      if (action === 'shutdown') {
        setTimeout(() => shutdown('ipc-shutdown'), 30);
        return { ok: true, shuttingDown: true };
      }
      return { ok: false, error: `Unknown command: ${action}` };
    },
    onError(err) {
      log(`IPC error: ${err}`);
    },
  });

  let stopCancel = () => {};
  let shortcutHealTimer = null;
  let shuttingDown = false;

  async function shutdown(reason = 'signal') {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Daemon shutting down (${reason})`);
    clearFocusFallbackTimer();
    if (shortcutHealTimer) clearInterval(shortcutHealTimer);
    stopCancel();
    sm.saveToDisk(statePath);
    await bridge.stop({ restoreRemote: true });
    await ipc.stop();
    try {
      if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    } catch {}
    if (!options.keepProcessAlive) {
      process.exit(0);
    }
  }

  // Avoid duplicate daemon instances on the same pipe
  try {
    const alive = await sendPipeCommand(config.pipeName, { type: 'cmd', action: 'ping' }, 400, ipcToken);
    if (alive?.ok) {
      log(`Existing daemon already active (PID ${alive.pid}); exiting.`);
      return null;
    }
  } catch {}

  await ipc.start();
  fs.mkdirSync(path.dirname(pidPath), { recursive: true });
  fs.writeFileSync(pidPath, `${process.pid}\n`, 'utf8');

  if (lsLogPath) {
    stopCancel = startCancelWatcher(lsLogPath, async (ev) => {
      if (sm.handleCancel(ev)) {
        log(`Event CancelRollback conv=${String(ev.conversationId || '').slice(0, 8)} -> count=${sm.getCount()}`);
        await syncBadgeAndPersist();
      }
    });
  }

  bridge.start();

  if (config.autoHealShortcuts) {
    const runHeal = () => {
      try {
        const res = ensureWin32InspectShortcuts({
          inspectHost: config.inspectHost,
          inspectPort: config.inspectPort,
          channel: config.channel,
          shortcutSigPath: paths.shortcutSigPath,
        });
        if (res.patched > 0) {
          log(`Auto-healed ${res.patched} Windows shortcut(s) with --inspect=${config.inspectHost}:${config.inspectPort}`);
        }
      } catch (err) {
        log(`Shortcut heal error: ${err}`);
      }
    };
    runHeal();
    shortcutHealTimer = setInterval(runHeal, 5 * 60 * 1000);
    if (typeof shortcutHealTimer.unref === 'function') {
      shortcutHealTimer.unref();
    }
  }

  if (!options.skipSignalHandlers) {
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  }

  log(`GravityBadge daemon started (PID ${process.pid}, pipe=${config.pipeName}, inspect=${config.inspectHost}:${config.inspectPort})`);
  return { sm, bridge, ipc, shutdown };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  if (process.argv.includes('--once')) {
    const paths = getDefaultPaths();
    const cfg = loadConfig(getCliArg('--config', paths.configPath));
    console.log(JSON.stringify({ ok: true, mode: 'once', config: cfg }, null, 2));
  } else {
    runDaemon().catch((err) => {
      appendDaemonLog(`Fatal startup error: ${err?.stack || err}`);
      process.exit(1);
    });
  }
}
