import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const DEFAULT_PIPE = '\\\\.\\pipe\\gravitybadge-ipc';
export const DEFAULT_INSPECT_HOST = '127.0.0.1';
export const DEFAULT_INSPECT_PORT = 9239;

export function getDefaultPipeName() {
  const account = `${process.env.USERDOMAIN || 'local'}\\${process.env.USERNAME || os.userInfo().username}`;
  const suffix = crypto.createHash('sha256').update(account).digest('hex').slice(0, 16);
  return `${DEFAULT_PIPE}-${suffix}`;
}

export function getDefaultInspectPort() {
  const account = `${process.env.USERDOMAIN || 'local'}\\${process.env.USERNAME || os.userInfo().username}`;
  const value = parseInt(crypto.createHash('sha256').update(account).digest('hex').slice(0, 6), 16);
  return 9300 + (value % 1000);
}

export function getDefaultPaths(homeDir = os.homedir(), appDataDir = process.env.APPDATA || '') {
  const installDir = path.join(homeDir, '.gemini', 'antigravity', 'gravitybadge');
  const pluginInstallDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'gravitybadge');
  return {
    installDir,
    pluginInstallDir,
    configPath: path.join(installDir, 'config.json'),
    tokenPath: path.join(installDir, 'ipc-token'),
    statePath: path.join(installDir, 'state.json'),
    logPath: path.join(installDir, 'daemon.log'),
    pidPath: path.join(installDir, 'daemon.pid'),
    shortcutSigPath: path.join(installDir, 'win32-shortcut-sig.json'),
    lsLogPath: appDataDir
      ? path.join(appDataDir, 'Antigravity', 'logs', 'language_server.log')
      : '',
  };
}

export function createDefaultConfig(overrides = {}) {
  return {
    enabled: true,
    inspectHost: DEFAULT_INSPECT_HOST,
    inspectPort: getDefaultInspectPort(),
    pipeName: getDefaultPipeName(),
    badgeMode: 'overlay', // 'overlay' | 'top-left' | 'both'
    clearMode: 'conversation', // 'conversation' | 'window-focus'
    fallbackClearOnFocusMs: 0,
    countErrors: false,
    autoHealShortcuts: true,
    autoRelaunchOnColdStart: false,
    channel: 'auto', // 'auto' | 'stable' | 'insiders'
    ...overrides,
  };
}

function normalizeConfig(config) {
  const defaults = createDefaultConfig();
  const normalized = { ...defaults };
  if (typeof config.enabled === 'boolean') normalized.enabled = config.enabled;
  if (typeof config.inspectHost === 'string' && config.inspectHost === DEFAULT_INSPECT_HOST) {
    normalized.inspectHost = config.inspectHost;
  }
  if (Number.isInteger(config.inspectPort) && config.inspectPort >= 1024 && config.inspectPort <= 65535) {
    normalized.inspectPort = config.inspectPort;
  }
  if (
    typeof config.pipeName === 'string' &&
    config.pipeName.startsWith('\\\\.\\pipe\\') &&
    /^[A-Za-z0-9._-]{1,200}$/.test(config.pipeName.slice('\\\\.\\pipe\\'.length))
  ) {
    normalized.pipeName = config.pipeName;
  }
  if (['overlay', 'top-left', 'both'].includes(config.badgeMode)) normalized.badgeMode = config.badgeMode;
  if (['conversation', 'window-focus'].includes(config.clearMode)) normalized.clearMode = config.clearMode;
  if (Number.isInteger(config.fallbackClearOnFocusMs) && config.fallbackClearOnFocusMs >= 0 && config.fallbackClearOnFocusMs <= 300000) {
    normalized.fallbackClearOnFocusMs = config.fallbackClearOnFocusMs;
  }
  if (typeof config.countErrors === 'boolean') normalized.countErrors = config.countErrors;
  if (typeof config.autoHealShortcuts === 'boolean') normalized.autoHealShortcuts = config.autoHealShortcuts;
  if (typeof config.autoRelaunchOnColdStart === 'boolean') normalized.autoRelaunchOnColdStart = config.autoRelaunchOnColdStart;
  if (['auto', 'stable', 'insiders'].includes(config.channel)) normalized.channel = config.channel;
  return normalized;
}

export function loadConfig(configPath = getDefaultPaths().configPath) {
  try {
    if (!fs.existsSync(configPath)) {
      return createDefaultConfig();
    }
    const raw = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return createDefaultConfig();
    }
    return normalizeConfig(parsed);
  } catch {
    return createDefaultConfig();
  }
}

export function readIpcToken(tokenPath = getDefaultPaths().tokenPath) {
  try {
    const token = fs.readFileSync(tokenPath, 'utf8').trim();
    return /^[A-Za-z0-9_-]{43,128}$/.test(token) ? token : '';
  } catch {
    return '';
  }
}

export function ensureIpcToken(tokenPath = getDefaultPaths().tokenPath) {
  const existing = readIpcToken(tokenPath);
  if (existing) return existing;
  const token = crypto.randomBytes(32).toString('base64url');
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
  fs.writeFileSync(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  return token;
}

export function saveConfig(config, configPath = getDefaultPaths().configPath) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${configPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, configPath);
}

export function appendDaemonLog(message, logPath = getDefaultPaths().logPath) {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const line = `[${new Date().toISOString()}] ${message}\n`;
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
    // Logging must never crash daemon operations
  }
}
