import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptsDir, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = packageJson.version || '0.1.0';
const bundleName = `${packageJson.name}-v${version}`;
const payloadPath = path.join(rootDir, 'dist', `${bundleName}.zip`);
const outputPath = path.join(rootDir, 'dist', `${bundleName}-setup.exe`);
const stagingDir = path.join(rootDir, 'dist', `installer-staging-${process.pid}`);
const sedPath = path.join(stagingDir, 'gravitybadge.sed');
const commandPath = path.join(stagingDir, 'install.cmd');

if (!fs.existsSync(payloadPath)) {
  throw new Error(`Payload ZIP not found. Run node scripts/pack.mjs first: ${payloadPath}`);
}

fs.rmSync(stagingDir, { recursive: true, force: true });
fs.mkdirSync(stagingDir, { recursive: true });

try {
  fs.copyFileSync(payloadPath, path.join(stagingDir, path.basename(payloadPath)));

  const command = `@echo off
setlocal EnableExtensions
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo GravityBadge requires Node.js 22 or newer.
  echo Install Node.js from https://nodejs.org/ and run this installer again.
  pause
  exit /b 1
)

node -e "const major=Number(process.versions.node.split('.')[0]); if (!Number.isFinite(major) || major < 22) process.exit(1)"
if errorlevel 1 (
  echo.
  echo GravityBadge requires Node.js 22 or newer.
  echo Current Node.js version:
  node --version
  pause
  exit /b 1
)

set "PAYLOAD=%~dp0${path.basename(payloadPath)}"
set "TARGET=%TEMP%\\GravityBadge-${version}-%RANDOM%-%RANDOM%"

powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:PAYLOAD -DestinationPath $env:TARGET -Force"
if errorlevel 1 (
  echo.
  echo Failed to extract the GravityBadge package.
  pause
  exit /b 1
)

for /d %%D in ("%TARGET%\\*") do set "ROOT=%%~fD"
if not defined ROOT (
  echo.
  echo The GravityBadge package is missing its root directory.
  pause
  exit /b 1
)

pushd "%ROOT%"
echo.
echo Installing GravityBadge ${version} for the current Windows user...
node install.mjs doctor
node install.mjs install
set "RESULT=%ERRORLEVEL%"
popd

rmdir /s /q "%TARGET%" >nul 2>&1

if not "%RESULT%"=="0" (
  echo.
  echo GravityBadge installation failed with code %RESULT%.
  pause
  exit /b %RESULT%
)

echo.
echo GravityBadge installation completed for the current Windows user.
echo If Antigravity was already running without Inspector support, run the relaunch command shown above when it is idle.
pause
exit /b 0
`;
  fs.writeFileSync(commandPath, command, 'utf8');

  const sed = `[Version]
Class=IEXPRESS
SEDVersion=3

[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=1
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=1
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=${outputPath}
FriendlyName=GravityBadge ${version} Setup
AppLaunched=install.cmd
PostInstallCmd=<None>
SourceFiles=SourceFiles

[Strings]
FILE0=${path.basename(payloadPath)}
FILE1=install.cmd

[SourceFiles]
SourceFiles0=${stagingDir}

[SourceFiles0]
%FILE0%=
%FILE1%=
`;
  fs.writeFileSync(sedPath, sed, 'utf8');

  if (fs.existsSync(outputPath)) {
    fs.unlinkSync(outputPath);
  }

  const result = spawnSync('iexpress.exe', ['/N', sedPath], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 120000,
  });

  if (result.status !== 0 || !fs.existsSync(outputPath)) {
    throw new Error(`IExpress failed: ${result.stderr || result.stdout || `exit ${result.status}`}`);
  }

  const stat = fs.statSync(outputPath);
  console.log(
    JSON.stringify(
      {
        ok: true,
        outputPath,
        bytes: stat.size,
        version,
        nodeRequirement: '>=22.0.0',
        generatedOn: os.platform(),
      },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(stagingDir, { recursive: true, force: true });
}
