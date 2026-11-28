import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const TASK_NAME = 'GravityBadgeDaemon';
const VBS_FILENAME = 'GravityBadgeDaemon.vbs';
const INSPECT_FLAG_RE = /(?:^|\s)--inspect(?:-brk)?(?:=|\s|$)/i;

export function getAntigravityExeCandidates(channel = 'auto') {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const list = [];
  if (channel !== 'insiders') {
    list.push(
      path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
      path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
      path.join(progFiles, 'Antigravity', 'Antigravity.exe'),
    );
  }
  if (channel !== 'stable') {
    list.push(
      path.join(localAppData, 'Programs', 'Antigravity - Insiders', 'Antigravity - Insiders.exe'),
      path.join(progFiles, 'Antigravity - Insiders', 'Antigravity - Insiders.exe'),
    );
  }
  return Array.from(new Set(list));
}

export function findInstalledAntigravityExe(channel = 'auto') {
  for (const cand of getAntigravityExeCandidates(channel)) {
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {}
  }
  return null;
}

export function readAntigravityFuses(exePath) {
  if (!exePath || !fs.existsSync(exePath)) {
    return { found: false, reason: 'executable_not_found' };
  }
  const buf = fs.readFileSync(exePath);
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
  const idx = buf.indexOf(sentinel);
  if (idx < 0) {
    return { found: false, reason: 'sentinel_not_found' };
  }
  const off = idx + sentinel.length;
  const fuseVersion = buf[off];
  const fuseWireLen = buf[off + 1];
  const names = [
    'RunAsNode',
    'EnableCookieEncryption',
    'EnableNodeOptionsEnvironmentVariable',
    'EnableNodeCliInspectArguments',
    'EnableEmbeddedAsarIntegrityValidation',
    'OnlyLoadAppFromAsar',
    'LoadBrowserProcessSpecificV8Snapshot',
    'GrantFileProtocolExtraPrivileges',
    'WasmTrapHandlers',
  ];
  const fuses = {};
  for (let k = 0; k < fuseWireLen; k++) {
    fuses[names[k] || `Fuse_${k}`] = String.fromCharCode(buf[off + 2 + k]);
  }
  return {
    found: true,
    fuseVersion,
    fuseWireLen,
    fuses,
    inspectEnabled: fuses.EnableNodeCliInspectArguments === '1',
  };
}

export function resolveNodeExecutable() {
  const major = parseInt(String(process.versions.node || '0').split('.')[0], 10);
  if (Number.isFinite(major) && major >= 22 && process.execPath && fs.existsSync(process.execPath)) {
    return process.execPath;
  }

  const whereRes = spawnSync('where.exe', ['node'], { windowsHide: true, encoding: 'utf8' });
  if (whereRes.status === 0 && whereRes.stdout) {
    for (const line of whereRes.stdout.split(/\r?\n/)) {
      const p = line.trim();
      if (p && fs.existsSync(p)) return p;
    }
  }

  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node.exe'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }

  return process.execPath || 'node';
}

export function mergeShortcutArguments(existingArgs = '', inspectHost = '127.0.0.1', inspectPort = 9239) {
  const trimmed = String(existingArgs || '').trim();
  if (INSPECT_FLAG_RE.test(trimmed)) {
    return trimmed;
  }
  const flag = `--inspect=${inspectHost}:${inspectPort}`;
  return trimmed ? `${trimmed} ${flag}` : flag;
}

export function removeInspectFromArguments(existingArgs = '') {
  const tokens = tokenizeCmdLine(String(existingArgs || ''));
  const filtered = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (/^--inspect(?:-brk)?(?:=.*)?$/i.test(tok)) {
      if (!tok.includes('=') && i + 1 < tokens.length && !tokens[i + 1].startsWith('-')) {
        i++;
      }
      continue;
    }
    filtered.push(quoteArgIfNeeded(tok));
  }
  return filtered.join(' ');
}

export function tokenizeCmdLine(cmdLine = '') {
  const tokens = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < cmdLine.length; i++) {
    const ch = cmdLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) {
    tokens.push(cur);
  }
  return tokens;
}

function quoteArgIfNeeded(arg) {
  if (/[\s"]/.test(arg)) {
    return `"${arg.replace(/"/g, '\\"')}"`;
  }
  return arg;
}

const TRANSIENT_OR_INTERNAL_PREFIXES = [
  '--type=',
  '--import=',
  '--crashpad',
  '--utility-sub-type=',
  '--mojo-platform-channel-handle=',
  '--field-trial-handle=',
  '--variations-seed-version',
  '--service-sandbox-type=',
  '--gpu-',
  '--renderer-',
  '--updated',
  '--ms-enable-electron-run-as-node',
  '--original-process-start-time=',
];

function isInternalOrTransientArg(tok) {
  const lower = String(tok || '').toLowerCase();
  if (!lower) return true;
  if (TRANSIENT_OR_INTERNAL_PREFIXES.some((p) => lower.startsWith(p))) return true;
  if (/sidecar_sdk/i.test(lower)) return true;
  if (lower === 'main.mjs') return true;
  return false;
}

export function buildRelaunchArguments(
  existingCmdLine = '',
  inspectHost = '127.0.0.1',
  inspectPort = 9239,
  extraArgs = [],
) {
  const tokens = tokenizeCmdLine(String(existingCmdLine || ''));
  const kept = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (i === 0 && /\.exe$/i.test(tok)) {
      continue;
    }
    if (isInternalOrTransientArg(tok)) {
      continue;
    }
    if (!kept.includes(tok)) {
      kept.push(tok);
    }
  }

  const extraTokens = Array.isArray(extraArgs)
    ? extraArgs
    : tokenizeCmdLine(String(extraArgs || ''));
  for (const tok of extraTokens) {
    if (!tok || /\.exe$/i.test(tok) || isInternalOrTransientArg(tok)) {
      continue;
    }
    if (/^--inspect(?:-brk)?(?:=|$)/i.test(tok)) {
      continue;
    }
    const flagKey = tok.includes('=') ? tok.split('=')[0].toLowerCase() : tok.toLowerCase();
    const alreadyHasFlag = kept.some((existing) => {
      const existingKey = existing.includes('=')
        ? existing.split('=')[0].toLowerCase()
        : existing.toLowerCase();
      return existingKey === flagKey;
    });
    if (!alreadyHasFlag) {
      kept.push(tok);
    }
  }

  const hasInspect = kept.some((t) => /^--inspect(?:-brk)?(?:=|$)/i.test(t));
  if (!hasInspect) {
    kept.push(`--inspect=${inspectHost}:${inspectPort}`);
  }

  return kept;
}

export function getShortcutDirsPsLines() {
  return [
    `$dirs = @(`,
    `  [Environment]::GetFolderPath('Desktop'),`,
    `  [Environment]::GetFolderPath('CommonDesktopDirectory'),`,
    `  [Environment]::GetFolderPath('Programs'),`,
    `  [Environment]::GetFolderPath('CommonPrograms'),`,
    `  (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar')`,
    `) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique`,
  ];
}

export function inspectWin32Shortcuts(channel = 'auto') {
  if (process.platform !== 'win32') return { ok: true, shortcuts: [] };
  const targetRegex =
    channel === 'stable'
      ? 'Antigravity\\.exe$'
      : channel === 'insiders'
        ? 'Antigravity - Insiders\\.exe$'
        : 'Antigravity( - Insiders)?\\.exe$';

  const ps = [
    `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
    `$ErrorActionPreference = 'SilentlyContinue'`,
    ...getShortcutDirsPsLines(),
    `$wsh = New-Object -ComObject WScript.Shell`,
    `$items = @()`,
    `foreach ($d in $dirs) {`,
    `  foreach ($f in (Get-ChildItem -Path $d -Filter '*.lnk' -Recurse -Depth 2)) {`,
    `    $sc = $wsh.CreateShortcut($f.FullName)`,
    `    $tp = [string]$sc.TargetPath`,
    `    if ($tp -match '${targetRegex}') {`,
    `      $args = [string]$sc.Arguments`,
    `      $items += @{ path = $f.FullName; target = $tp; arguments = $args; hasInspect = ($args -match '(^|\\s)--inspect') }`,
    `    }`,
    `  }`,
    `}`,
    `ConvertTo-Json -InputObject @($items) -Compress -Depth 3`,
  ].join('\n');

  const res = spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { windowsHide: true, encoding: 'utf8', timeout: 15000 },
  );

  if (res.status !== 0) {
    return { ok: false, error: res.stderr || 'powershell_failed', shortcuts: [] };
  }
  try {
    const parsed = JSON.parse((res.stdout || '[]').trim() || '[]');
    return { ok: true, shortcuts: Array.isArray(parsed) ? parsed : [parsed] };
  } catch {
    return { ok: true, shortcuts: [] };
  }
}

export function computeExeSignature(channel = 'auto') {
  const parts = [];
  for (const exe of getAntigravityExeCandidates(channel)) {
    try {
      const st = fs.statSync(exe, { throwIfNoEntry: false });
      if (st) parts.push(`${exe}:${Math.round(st.mtimeMs)}:${st.size}`);
    } catch {}
  }
  return parts.join('|');
}

export function ensureWin32InspectShortcuts({
  inspectHost = '127.0.0.1',
  inspectPort = 9239,
  channel = 'auto',
  shortcutSigPath = null,
  force = false,
} = {}) {
  if (process.platform !== 'win32') return { ok: true, patched: 0, skipped: true };

  const currentSig = computeExeSignature(channel);
  if (!force && shortcutSigPath && fs.existsSync(shortcutSigPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(shortcutSigPath, 'utf8'));
      if (saved?.sig === currentSig && saved?.inspectPort === inspectPort) {
        return { ok: true, patched: 0, cached: true };
      }
    } catch {}
  }

  const inspection = inspectWin32Shortcuts(channel);
  if (!inspection.ok) return { ok: false, patched: 0, error: inspection.error };

  const updates = [];
  for (const sc of inspection.shortcuts) {
    const nextArgs = mergeShortcutArguments(sc.arguments, inspectHost, inspectPort);
    if (nextArgs !== String(sc.arguments || '').trim()) {
      updates.push({ path: sc.path, nextArgs });
    }
  }

  if (updates.length > 0) {
    const encoded = Buffer.from(JSON.stringify(updates), 'utf8').toString('base64');
    const psApply = [
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
      `$ErrorActionPreference = 'Stop'`,
      `$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}'))`,
      `$items = $json | ConvertFrom-Json`,
      `$wsh = New-Object -ComObject WScript.Shell`,
      `foreach ($it in $items) {`,
      `  $sc = $wsh.CreateShortcut($it.path)`,
      `  $sc.Arguments = [string]$it.nextArgs`,
      `  $sc.Save()`,
      `}`,
    ].join('\n');

    const res = spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psApply],
      { windowsHide: true, encoding: 'utf8', timeout: 15000 },
    );
    if (res.status !== 0) {
      return { ok: false, patched: 0, error: res.stderr || 'shortcut_save_failed' };
    }
  }

  if (shortcutSigPath) {
    try {
      fs.mkdirSync(path.dirname(shortcutSigPath), { recursive: true });
      fs.writeFileSync(
        shortcutSigPath,
        `${JSON.stringify({ sig: currentSig, inspectPort, updatedAt: new Date().toISOString(), patched: updates.length }, null, 2)}\n`,
        'utf8',
      );
    } catch {}
  }

  return { ok: true, patched: updates.length, totalScanned: inspection.shortcuts.length };
}

export function restoreWin32Shortcuts(channel = 'auto') {
  if (process.platform !== 'win32') return { ok: true, restored: 0 };

  const inspection = inspectWin32Shortcuts(channel);
  if (!inspection.ok) return { ok: false, restored: 0, error: inspection.error };

  const updates = [];
  for (const sc of inspection.shortcuts) {
    const nextArgs = removeInspectFromArguments(sc.arguments);
    if (nextArgs !== String(sc.arguments || '').trim()) {
      updates.push({ path: sc.path, nextArgs });
    }
  }

  if (updates.length > 0) {
    const encoded = Buffer.from(JSON.stringify(updates), 'utf8').toString('base64');
    const psRestore = [
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
      `$ErrorActionPreference = 'Stop'`,
      `$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}'))`,
      `$items = $json | ConvertFrom-Json`,
      `$wsh = New-Object -ComObject WScript.Shell`,
      `foreach ($it in $items) {`,
      `  $sc = $wsh.CreateShortcut($it.path)`,
      `  $sc.Arguments = [string]$it.nextArgs`,
      `  $sc.Save()`,
      `}`,
    ].join('\n');

    const res = spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psRestore],
      { windowsHide: true, encoding: 'utf8', timeout: 15000 },
    );
    if (res.status !== 0) {
      return { ok: false, restored: 0, error: res.stderr || 'shortcut_restore_failed' };
    }
  }

  return { ok: true, restored: updates.length };
}

const RUN_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

export function installScheduledTask({ nodeExe, installDir }) {
  if (process.platform !== 'win32') return { ok: false, error: 'win32_only' };
  fs.mkdirSync(installDir, { recursive: true });
  const daemonEntry = path.join(installDir, 'daemon', 'index.mjs');
  const vbsPath = path.join(installDir, VBS_FILENAME);
  const vbsContent = [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run """${nodeExe}"" ""${daemonEntry}""", 0, False`,
    '',
  ].join('\r\n');
  fs.writeFileSync(vbsPath, vbsContent, 'utf8');

  const tr = `wscript.exe //B //Nologo "${vbsPath}"`;
  const res = spawnSync(
    'reg.exe',
    ['add', RUN_REG_KEY, '/v', TASK_NAME, '/t', 'REG_SZ', '/d', tr, '/f'],
    { windowsHide: true, encoding: 'utf8', timeout: 10000 },
  );
  if (res.status !== 0) {
    return { ok: false, error: (res.stderr || res.stdout || '').trim(), vbsPath };
  }
  return { ok: true, method: 'hkcu-run', taskName: TASK_NAME, vbsPath };
}

export function inspectScheduledTask() {
  if (process.platform !== 'win32') return { installed: false };
  const regRes = spawnSync(
    'reg.exe',
    ['query', RUN_REG_KEY, '/v', TASK_NAME],
    { windowsHide: true, encoding: 'utf8', timeout: 8000 },
  );
  if (regRes.status === 0) {
    return {
      installed: true,
      method: 'hkcu-run',
      taskName: TASK_NAME,
      details: regRes.stdout.trim(),
    };
  }

  const schRes = spawnSync('schtasks', ['/Query', '/TN', TASK_NAME, '/FO', 'LIST'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 8000,
  });
  return {
    installed: schRes.status === 0,
    method: schRes.status === 0 ? 'schtasks' : null,
    taskName: TASK_NAME,
    details: schRes.status === 0 ? schRes.stdout.trim() : null,
  };
}

export function uninstallScheduledTask(installDir) {
  if (process.platform !== 'win32') return { ok: true };
  const regRes = spawnSync(
    'reg.exe',
    ['delete', RUN_REG_KEY, '/v', TASK_NAME, '/f'],
    { windowsHide: true, encoding: 'utf8', timeout: 8000 },
  );
  const schRes = spawnSync('schtasks', ['/Delete', '/TN', TASK_NAME, '/F'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 8000,
  });
  if (installDir) {
    try {
      const vbsPath = path.join(installDir, VBS_FILENAME);
      if (fs.existsSync(vbsPath)) fs.unlinkSync(vbsPath);
    } catch {}
  }
  return { ok: true, deleted: regRes.status === 0 || schRes.status === 0 };
}

export function readWin32TaskbarBadgesSetting() {
  if (process.platform !== 'win32') return { enabled: true, value: null };
  const res = spawnSync(
    'reg.exe',
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', '/v', 'TaskbarBadges'],
    { windowsHide: true, encoding: 'utf8', timeout: 5000 },
  );
  if (res.status !== 0) {
    return { enabled: true, value: null, source: 'default-enabled' };
  }
  const m = String(res.stdout || '').match(/TaskbarBadges\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i);
  if (!m) {
    return { enabled: true, value: null, source: 'default-enabled' };
  }
  const num = m[1].startsWith('0x') ? parseInt(m[1], 16) : parseInt(m[1], 10);
  return { enabled: num !== 0, value: num, source: 'registry' };
}

export function startDaemonDetached({ nodeExe, installDir }) {
  const daemonEntry = path.join(installDir, 'daemon', 'index.mjs');
  if (process.platform === 'win32') {
    const cmdLine = `"${nodeExe}" "${daemonEntry}"`;
    const ps = [
      `$ErrorActionPreference = 'Stop'`,
      `$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance()`,
      `$startup.ShowWindow = 0`,
      `$res = ([wmiclass]'Win32_Process').Create('${cmdLine.replace(/'/g, "''")}', '${installDir.replace(/'/g, "''")}', $startup)`,
      `if ($res.ReturnValue -eq 0 -and $res.ProcessId -gt 0) { Write-Output $res.ProcessId } else { exit 1 }`,
    ].join('; ');
    const wmiRes = spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true, encoding: 'utf8', timeout: 8000 },
    );
    if (wmiRes.status === 0) {
      const pid = parseInt((wmiRes.stdout || '').trim(), 10);
      if (Number.isFinite(pid) && pid > 0) {
        return pid;
      }
    }
  }

  const child = spawn(nodeExe, [daemonEntry], {
    cwd: installDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return child.pid;
}

export function probeRunningAntigravityProcesses(channel = 'auto') {
  if (process.platform !== 'win32') return [];
  const ps = [
    `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
    `$all = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe' OR Name = 'Antigravity - Insiders.exe'" -ErrorAction SilentlyContinue)`,
    `$guiParents = @{}`,
    `foreach ($p in $all) { if ($p.CommandLine -match '--type=(renderer|gpu-process)') { $guiParents[[int]$p.ParentProcessId] = $true } }`,
    `$procs = @($all | Where-Object { $_.CommandLine -notmatch '--type=|--crashpad|--utility-sub-type=|--ms-enable-electron-run-as-node' } | ForEach-Object { $isGui = $guiParents.ContainsKey([int]$_.ProcessId); $hasSidecar = ($_.CommandLine -match '--import=|sidecar_sdk'); if ($isGui -or -not $hasSidecar) { @{ pid = [int]$_.ProcessId; name = [string]$_.Name; exe = [string]$_.ExecutablePath; cmd = [string]$_.CommandLine; isGuiMain = $isGui } } })`,
    `ConvertTo-Json -InputObject @($procs) -Compress -Depth 3`,
  ].join('\n');

  const res = spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { windowsHide: true, encoding: 'utf8', timeout: 8000 },
  );
  if (res.status !== 0) return [];
  try {
    const raw = JSON.parse((res.stdout || '[]').trim() || '[]');
    const arr = Array.isArray(raw) ? raw : [raw];
    return arr
      .filter((p) => p && p.pid)
      .map((p) => {
        const ch = /insiders/i.test(p.name || p.exe || '') ? 'insiders' : 'stable';
        return {
          pid: p.pid,
          channel: ch,
          exePath: p.exe || '',
          cmd: p.cmd || '',
          isGuiMain: Boolean(p.isGuiMain),
          hasInspectFlag: INSPECT_FLAG_RE.test(p.cmd || ''),
        };
      })
      .filter((p) => channel === 'auto' || p.channel === channel)
      .sort((a, b) => Number(b.isGuiMain) - Number(a.isGuiMain));
  } catch {
    return [];
  }
}

export function hasActiveConversationWal(channel = 'auto', windowSec = 15) {
  const home = os.homedir();
  const dirs = [];
  if (channel !== 'insiders') dirs.push(path.join(home, '.gemini', 'antigravity', 'conversations'));
  if (channel !== 'stable') dirs.push(path.join(home, '.gemini', 'antigravity-insiders', 'conversations'));

  const now = Date.now();
  const windowMs = windowSec * 1000;
  const active = [];
  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.db-wal')) continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full, { throwIfNoEntry: false });
        if (st && st.size > 4096 && now - st.mtimeMs < windowMs) {
          active.push({ file: name, ageMs: Math.round(now - st.mtimeMs), bytes: st.size });
        }
      }
    } catch {}
  }
  return active;
}
