import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function copyDirFiltered(srcDir, destDir, predicate = () => true) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (!predicate(srcPath, entry)) continue;
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath, predicate);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function listFilesRecursive(dir, baseDir = dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, baseDir));
    } else {
      results.push({
        fullPath: full,
        relPath: path.relative(baseDir, full).replace(/\\/g, '/'),
      });
    }
  }
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const version = pkg.version || '0.1.0';
  const bundleName = `${pkg.name || 'gravitybadge'}-v${version}`;

  const distDir = path.join(ROOT_DIR, 'dist');
  const stagingParent = path.join(distDir, 'staging');
  const stagingRoot = path.join(stagingParent, bundleName);
  const zipPath = path.join(distDir, `${bundleName}.zip`);
  const manifestPath = path.join(distDir, 'manifest.json');

  fs.rmSync(stagingParent, { recursive: true, force: true });
  fs.mkdirSync(stagingRoot, { recursive: true });

  try {
    // 1. Stage root files
    for (const file of ['package.json', 'README.md', 'SKILL.md', 'LICENSE', 'install.mjs', '.gitignore']) {
      const src = path.join(ROOT_DIR, file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(stagingRoot, file));
      }
    }

    // 2. Stage assets/, scripts/, plugin/, daemon/, and unit tests (*.test.mjs)
    if (fs.existsSync(path.join(ROOT_DIR, 'assets'))) {
      copyDirFiltered(path.join(ROOT_DIR, 'assets'), path.join(stagingRoot, 'assets'));
    }
    fs.mkdirSync(path.join(stagingRoot, 'scripts'), { recursive: true });
    for (const scriptFile of ['pack.mjs', 'build-installer.mjs']) {
      const src = path.join(ROOT_DIR, 'scripts', scriptFile);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(stagingRoot, 'scripts', scriptFile));
      }
    }
    copyDirFiltered(path.join(ROOT_DIR, 'plugin'), path.join(stagingRoot, 'plugin'));
    copyDirFiltered(path.join(ROOT_DIR, 'daemon'), path.join(stagingRoot, 'daemon'));
    copyDirFiltered(
      path.join(ROOT_DIR, 'tests'),
      path.join(stagingRoot, 'tests'),
      (srcPath, entry) => !entry.isDirectory() && entry.name.endsWith('.test.mjs'),
    );

    // 3. Scan staged text files for accidental hardcoded machine-specific user paths
    const forbiddenRe = /C:\\Users\\(?!demo\b|username\b|<|your)/i;
    const binaryExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico', '.exe', '.zip']);
    const stagedFiles = listFilesRecursive(stagingRoot);
    for (const f of stagedFiles) {
      if (f.relPath === 'scripts/pack.mjs') continue;
      if (binaryExts.has(path.extname(f.relPath).toLowerCase())) continue;
      const text = fs.readFileSync(f.fullPath, 'utf8');
      if (forbiddenRe.test(text)) {
        throw new Error(`Forbidden machine-specific user path found in staged file: ${f.relPath}`);
      }
    }

    // 4. Create zip archive
    if (fs.existsSync(zipPath)) {
      fs.unlinkSync(zipPath);
    }
    const ps = `Compress-Archive -Path '${stagingRoot.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -CompressionLevel Optimal -Force`;
    const zipRes = spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true, encoding: 'utf8', timeout: 20000 },
    );
    if (zipRes.status !== 0) {
      throw new Error(`Compress-Archive failed: ${zipRes.stderr || zipRes.stdout}`);
    }

    // 5. Write manifest
    const zipBuf = fs.readFileSync(zipPath);
    const manifest = {
      name: pkg.name,
      version,
      createdAt: new Date().toISOString(),
      archive: path.basename(zipPath),
      bytes: zipBuf.length,
      files: stagedFiles.map((f) => ({
        path: f.relPath,
        bytes: fs.statSync(f.fullPath).size,
      })),
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    console.log(
      JSON.stringify(
        {
          ok: true,
          zipPath,
          manifestPath,
          bytes: zipBuf.length,
          fileCount: stagedFiles.length,
        },
        null,
        2,
      ),
    );
  } finally {
    fs.rmSync(stagingParent, { recursive: true, force: true });
  }
}

main();
