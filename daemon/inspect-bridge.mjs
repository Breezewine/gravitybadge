import { getInlinedComposerSource, formatBadgeText } from './badge-composer.mjs';

export const CONV_PATH_RE = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i;

export function extractConversationIdFromUrl(url) {
  const m = String(url || '').match(CONV_PATH_RE);
  return m ? m[1] : null;
}

export async function findInspectTarget(host = '127.0.0.1', port = 9239, timeoutMs = 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${host}:${port}/json/list`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    return list.find((t) => t && t.type === 'node' && t.webSocketDebuggerUrl) || list.find((t) => t && t.webSocketDebuggerUrl) || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildInstallBridgeScript(pipeName) {
  const composerSrc = getInlinedComposerSource();
  return `(async () => {
    const PIPE_NAME = ${JSON.stringify(pipeName)};
    const CONV_RE = ${CONV_PATH_RE.toString()};

    if (globalThis.__GRAVITYBADGE_BRIDGE__?.active) {
      try {
        await globalThis.__GRAVITYBADGE_BRIDGE__.dispose();
      } catch {}
    }

    let electronMod = null;
    let loaderUsed = null;
    for (const [name, fn] of [
      ['process.mainModule.require', () => process.mainModule?.require?.('electron')],
      ['globalThis.require', () => globalThis.require?.('electron')],
      ['createRequire', () => process.getBuiltinModule?.('module')?.createRequire?.(process.execPath)?.('electron')],
      ['dynamic-import', async () => { const ns = await import('electron'); return ns?.default ?? ns; }],
    ]) {
      try {
        const m = await fn();
        if (m && m.app && m.nativeImage) {
          electronMod = m;
          loaderUsed = name;
          break;
        }
      } catch {}
    }

    if (!electronMod) {
      return { ok: false, error: 'Failed to resolve electron module in main process' };
    }

    let netMod = null;
    for (const fn of [
      () => process.mainModule?.require?.('node:net'),
      () => process.getBuiltinModule?.('net'),
      () => globalThis.require?.('node:net'),
    ]) {
      try {
        const m = fn();
        if (m && typeof m.createConnection === 'function') {
          netMod = m;
          break;
        }
      } catch {}
    }

    ${composerSrc}

    const { app, BaseWindow, BrowserWindow, nativeImage, webContents, screen } = electronMod;

    function collectWindows() {
      const base = typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows() : [];
      const bw = typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [];
      return Array.from(new Set([...base, ...bw])).filter((w) => w && !w.isDestroyed());
    }

    let origCache = null;
    async function ensureOrigIcon() {
      if (origCache) return origCache;
      let origIcon = null;
      try {
        origIcon = await app.getFileIcon(process.execPath, { size: 'large' });
      } catch {}
      if (!origIcon || origIcon.isEmpty()) {
        try {
          origIcon = await app.getFileIcon(process.execPath, { size: 'normal' });
        } catch {}
      }
      if (!origIcon || origIcon.isEmpty()) {
        const fallbackBuf = Buffer.alloc(32 * 32 * 4, 0);
        for (let i = 0; i < 32 * 32; i++) {
          fallbackBuf[i * 4] = 80;
          fallbackBuf[i * 4 + 1] = 80;
          fallbackBuf[i * 4 + 2] = 80;
          fallbackBuf[i * 4 + 3] = 255;
        }
        origIcon = nativeImage.createFromBitmap(fallbackBuf, { width: 32, height: 32 });
      }
      const rawBitmap = origIcon.toBitmap();
      const actualSide = Math.round(Math.sqrt(rawBitmap.length / 4));
      const targetSide = actualSide >= 32 ? actualSide : 32;
      const normalizedOrig =
        rawBitmap.length === targetSide * targetSide * 4
          ? origIcon
          : origIcon.resize({ width: targetSide, height: targetSide });
      const normSize = normalizedOrig.getSize();
      const baseBgraBuf = Buffer.from(normalizedOrig.toBitmap());
      const bufSide = Math.round(Math.sqrt(baseBgraBuf.length / 4));
      const scaleFactor = bufSide / Math.max(1, normSize.width);
      origCache = { origIcon, baseBgraBuf, bufSide, scaleFactor };
      return origCache;
    }

    function getLocalHubViews() {
      try {
        const allWc = typeof webContents?.getAllWebContents === 'function' ? webContents.getAllWebContents() : [];
        return allWc.filter((wc) => {
          if (!wc || wc.isDestroyed()) return false;
          const url = String(wc.getURL() || '');
          return /^https?:\\/\\/(127\\.0\\.0\\.1|localhost)(:|\\/)/i.test(url);
        });
      } catch {
        return [];
      }
    }

    function isAppFocused() {
      const winFocused = collectWindows().some((w) => {
        try { return w.isFocused(); } catch { return false; }
      });
      if (winFocused) return true;
      return getLocalHubViews().some((wc) => {
        try { return Boolean(wc.isFocused?.()); } catch { return false; }
      });
    }

    function detectActiveConversationId() {
      try {
        const localViews = getLocalHubViews();
        const focusedWc = localViews.find((wc) => {
          try { return Boolean(wc.isFocused?.()); } catch { return false; }
        });
        if (focusedWc) {
          const m = String(focusedWc.getURL() || '').match(CONV_RE);
          return m ? m[1] : null;
        }
        if (isAppFocused()) {
          for (const wc of localViews) {
            const m = String(wc.getURL() || '').match(CONV_RE);
            if (m) return m[1];
          }
        }
      } catch {}
      return null;
    }

    let lastPushedKey = null;

    function pushWindowState(force = false) {
      if (!netMod) return;
      try {
        const wins = collectWindows();
        const focused = isAppFocused();
        const activeConversationId = detectActiveConversationId();
        const stateKey = focused + '|' + (activeConversationId || '');
        if (!force && stateKey === lastPushedKey) {
          return;
        }
        const payload = {
          type: 'window-state',
          focused,
          activeConversationId,
          windowCount: wins.length,
          sentAt: new Date().toISOString(),
        };
        const sock = netMod.createConnection(PIPE_NAME, () => {
          try {
            sock.write(JSON.stringify(payload) + '\\n', 'utf8', () => {
              lastPushedKey = stateKey;
              try { sock.destroy(); } catch {}
            });
          } catch {
            try { sock.destroy(); } catch {}
          }
        });
        sock.setTimeout(150, () => { try { sock.destroy(); } catch {} });
        sock.on('error', () => { try { sock.destroy(); } catch {} });
      } catch {}
    }

    const trackedWindows = new WeakSet();
    const trackedWebContents = new WeakSet();
    const windowCleanups = [];
    let lastApplied = { count: 0, text: '', mode: 'top-left' };

    function attachWindowListeners() {
      for (const win of collectWindows()) {
        if (trackedWindows.has(win)) continue;
        trackedWindows.add(win);
        const onFocus = () => pushWindowState();
        const onBlur = () => pushWindowState();
        win.on('focus', onFocus);
        win.on('blur', onBlur);
        windowCleanups.push(() => {
          try {
            if (!win.isDestroyed()) {
              win.off('focus', onFocus);
              win.off('blur', onBlur);
            }
          } catch {}
        });
      }

      try {
        for (const wc of getLocalHubViews()) {
          if (trackedWebContents.has(wc)) continue;
          trackedWebContents.add(wc);
          const onNav = () => pushWindowState();
          wc.on('did-navigate-in-page', onNav);
          wc.on('did-navigate', onNav);
          wc.on('focus', onNav);
          wc.on('blur', onNav);
          windowCleanups.push(() => {
            try {
              if (!wc.isDestroyed()) {
                wc.off('did-navigate-in-page', onNav);
                wc.off('did-navigate', onNav);
                wc.off('focus', onNav);
                wc.off('blur', onNav);
              }
            } catch {}
          });
        }
      } catch {}
    }

    async function applyBadge({ count = 0, text = '', mode = 'top-left' } = {}) {
      const n = Math.max(0, Math.floor(Number(count) || 0));
      const label = text || formatBadgeText(n);
      lastApplied = { count: n, text: label, mode };

      const wins = collectWindows();
      if (wins.length === 0) {
        return { ok: true, windowCount: 0, count: n, label, mode };
      }

      const { origIcon, baseBgraBuf, bufSide, scaleFactor } = await ensureOrigIcon();
      const displayScale = Number(screen?.getPrimaryDisplay?.()?.scaleFactor) || 1;
      const overlayPx = Math.max(16, Math.min(64, Math.round(16 * displayScale)));

      let compositeImg = null;
      let overlayImg = null;

      if (n > 0 && (mode === 'top-left' || mode === 'both')) {
        const compBuf = composeTopLeftIcon(baseBgraBuf, bufSide, label);
        compositeImg = nativeImage.createFromBitmap(compBuf, {
          width: bufSide,
          height: bufSide,
          scaleFactor,
        });
      }
      if (n > 0 && (mode === 'overlay' || mode === 'both')) {
        const overlayBuf = renderBadgeBitmap(label, overlayPx);
        overlayImg = nativeImage.createFromBitmap(overlayBuf, { width: overlayPx, height: overlayPx });
      }

      for (const win of wins) {
        if (win.isDestroyed()) continue;
        if (n <= 0) {
          try { if (typeof win.setOverlayIcon === 'function') win.setOverlayIcon(null, ''); } catch {}
          try { if (typeof win.setIcon === 'function') win.setIcon(origIcon); } catch {}
        } else {
          if (mode === 'top-left') {
            try { if (typeof win.setOverlayIcon === 'function') win.setOverlayIcon(null, ''); } catch {}
            if (compositeImg && !compositeImg.isEmpty() && typeof win.setIcon === 'function') {
              win.setIcon(compositeImg);
            }
          } else if (mode === 'overlay') {
            try { if (typeof win.setIcon === 'function') win.setIcon(origIcon); } catch {}
            if (overlayImg && !overlayImg.isEmpty() && typeof win.setOverlayIcon === 'function') {
              win.setOverlayIcon(overlayImg, label + ' unread completed session(s)');
            }
          } else if (mode === 'both') {
            if (compositeImg && !compositeImg.isEmpty() && typeof win.setIcon === 'function') {
              win.setIcon(compositeImg);
            }
            if (overlayImg && !overlayImg.isEmpty() && typeof win.setOverlayIcon === 'function') {
              win.setOverlayIcon(overlayImg, label + ' unread completed session(s)');
            }
          }
        }
      }

      return { ok: true, windowCount: wins.length, count: n, label, mode, overlayPx };
    }

    attachWindowListeners();
    const scanTimer = setInterval(() => {
      attachWindowListeners();
      pushWindowState(false);
    }, 500);
    if (typeof scanTimer.unref === 'function') scanTimer.unref();

    pushWindowState(true);

    globalThis.__GRAVITYBADGE_BRIDGE__ = {
      active: true,
      loaderUsed,
      applyBadge,
      pushWindowState,
      getStatus() {
        const wins = collectWindows();
        return {
          active: true,
          loaderUsed,
          windowCount: wins.length,
          focused: isAppFocused(),
          activeConversationId: detectActiveConversationId(),
          lastApplied,
        };
      },
      async dispose() {
        clearInterval(scanTimer);
        for (const cleanup of windowCleanups.splice(0)) {
          cleanup();
        }
        try {
          await applyBadge({ count: 0, text: '', mode: 'both' });
        } catch {}
        delete globalThis.__GRAVITYBADGE_BRIDGE__;
        return { ok: true, disposed: true };
      },
    };

    return {
      ok: true,
      alreadyInstalled: false,
      status: globalThis.__GRAVITYBADGE_BRIDGE__.getStatus(),
    };
  })()`;
}

export class InspectBridge {
  constructor(options = {}) {
    this.host = options.inspectHost || '127.0.0.1';
    this.port = Number(options.inspectPort) || 9239;
    this.pipeName = options.pipeName || '\\\\.\\pipe\\gravitybadge-ipc';
    this.onLog = options.onLog || (() => {});
    this.onWindowState = options.onWindowState || null;
    this.ws = null;
    this.connected = false;
    this.bridgeInstalled = false;
    this.stopped = false;
    this.nextMsgId = 1;
    this.pending = new Map();
    this.reconnectTimer = null;
    this.pendingBadge = { count: 0, mode: 'top-left' };
    this.lastRemoteStatus = null;
    this.lastError = null;
  }

  start() {
    this.stopped = false;
    this._scheduleConnect(0);
  }

  async stop({ restoreRemote = true } = {}) {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (restoreRemote && this.connected && this.bridgeInstalled) {
      try {
        await this.disposeRemote();
      } catch {}
    }
    this._closeSocket();
  }

  _scheduleConnect(delayMs = 2000) {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      await this._connectOnce();
    }, delayMs);
    if (typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  _closeSocket() {
    this.connected = false;
    this.bridgeInstalled = false;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Inspector WebSocket closed'));
    }
    this.pending.clear();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
  }

  async _connectOnce() {
    if (this.stopped || this.connected) return false;

    const target = await findInspectTarget(this.host, this.port, 1000);
    if (!target) {
      this._scheduleConnect(2500);
      return false;
    }

    try {
      await new Promise((resolve, reject) => {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        let settled = false;

        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { ws.close(); } catch {}
            reject(new Error('WebSocket connect timeout'));
          }
        }, 4000);

        ws.addEventListener('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.ws = ws;
          this.connected = true;
          this.lastError = null;
          resolve();
        });

        ws.addEventListener('message', (event) => {
          try {
            const msg = JSON.parse(String(event.data));
            if (msg.id && this.pending.has(msg.id)) {
              const entry = this.pending.get(msg.id);
              this.pending.delete(msg.id);
              clearTimeout(entry.timer);
              if (msg.error) {
                entry.reject(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
              } else if (msg.result?.exceptionDetails) {
                entry.reject(
                  new Error(`Remote exception: ${JSON.stringify(msg.result.exceptionDetails)}`),
                );
              } else {
                entry.resolve(msg.result?.result?.value);
              }
            }
          } catch {}
        });

        ws.addEventListener('close', () => {
          const wasConnected = this.connected;
          this._closeSocket();
          if (!this.stopped) {
            if (wasConnected) this.onLog('Inspector connection closed; will reconnect');
            this._scheduleConnect(2500);
          }
        });

        ws.addEventListener('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(err?.message || 'WebSocket error'));
          }
        });
      });

      const installed = await this.evaluate(buildInstallBridgeScript(this.pipeName));
      if (!installed?.ok && !installed?.alreadyInstalled) {
        throw new Error(installed?.error || 'Failed to install remote bridge');
      }
      this.bridgeInstalled = true;
      this.lastRemoteStatus = installed.status || null;
      this.onLog(`Connected to Antigravity main inspector (${this.host}:${this.port})`);

      if (this.onWindowState && this.lastRemoteStatus) {
        await this.onWindowState(this.lastRemoteStatus);
      }

      await this.applyBadge(this.pendingBadge.count, this.pendingBadge.mode);
      return true;
    } catch (err) {
      this.lastError = String(err);
      this._closeSocket();
      this._scheduleConnect(2500);
      return false;
    }
  }

  evaluate(expression, timeoutMs = 10000) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Inspector not connected'));
    }
    const id = this.nextMsgId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Inspector Runtime.evaluate timeout'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: {
            expression,
            awaitPromise: true,
            returnByValue: true,
          },
        }),
      );
    });
  }

  async applyBadge(count, mode = 'top-left') {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    const text = formatBadgeText(n);
    this.pendingBadge = { count: n, mode };

    if (!this.connected || !this.bridgeInstalled) {
      return { ok: false, queued: true, count: n, text, mode };
    }

    try {
      const res = await this.evaluate(
        `globalThis.__GRAVITYBADGE_BRIDGE__?.applyBadge(${JSON.stringify({ count: n, text, mode })})`,
      );
      if (res) {
        this.lastRemoteStatus = { ...(this.lastRemoteStatus || {}), lastApplied: { count: n, text, mode }, windowCount: res.windowCount };
      }
      return res;
    } catch (err) {
      this.lastError = String(err);
      return { ok: false, error: String(err) };
    }
  }

  async refreshRemoteStatus() {
    if (!this.connected || !this.bridgeInstalled) {
      return this.getStatus();
    }
    try {
      const st = await this.evaluate('globalThis.__GRAVITYBADGE_BRIDGE__?.getStatus()');
      if (st) this.lastRemoteStatus = st;
    } catch (err) {
      this.lastError = String(err);
    }
    return this.getStatus();
  }

  async disposeRemote() {
    if (!this.connected || !this.bridgeInstalled) return { ok: true, alreadyDisconnected: true };
    const res = await this.evaluate('globalThis.__GRAVITYBADGE_BRIDGE__?.dispose()');
    this.bridgeInstalled = false;
    return res;
  }

  getStatus() {
    return {
      host: this.host,
      port: this.port,
      connected: this.connected,
      bridgeInstalled: this.bridgeInstalled,
      pendingBadge: this.pendingBadge,
      remoteStatus: this.lastRemoteStatus,
      lastError: this.lastError,
    };
  }
}
