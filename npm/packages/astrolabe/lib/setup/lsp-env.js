'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_LSP_TIMEOUT = '300';

function pathForPlatform(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function readPathEnv(env, platform = process.platform) {
  if (!env || typeof env !== 'object') return '';
  if (typeof env.PATH === 'string' && env.PATH) return env.PATH;
  if (typeof env.Path === 'string' && env.Path) return env.Path;
  if (platform === 'win32') {
    for (const [k, v] of Object.entries(env)) {
      if (k.toLowerCase() === 'path' && typeof v === 'string' && v) {
        return v;
      }
    }
  }
  return '';
}

function normalizePathKey(dir, platform = process.platform) {
  if (platform === 'win32') {
    let d = dir.replace(/\//g, '\\').toLowerCase();
    while (d.length > 1 && d.endsWith('\\')) {
      if (/^[a-z]:\\$/.test(d)) break;
      d = d.slice(0, -1);
    }
    return d;
  }
  let d = dir;
  while (d.length > 1 && d.endsWith('/')) {
    d = d.slice(0, -1);
  }
  return d;
}

function whichOnPath(
  cmd,
  env = process.env,
  { platform = process.platform, existsFn = fs.existsSync, statFn } = {},
) {
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathImpl = pathForPlatform(platform);
  const safeEnv = env && typeof env === 'object' ? env : {};
  const pathVar = readPathEnv(safeEnv, platform);
  const resolvedStatFn =
    statFn !== undefined
      ? statFn
      : existsFn === fs.existsSync
        ? fs.statSync
        : null;
  const rawExts =
    platform === 'win32'
      ? (safeEnv.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];
  const exts = [];
  const seenExt = new Set();
  for (const ext of rawExts) {
    if (!seenExt.has(ext)) {
      seenExt.add(ext);
      exts.push(ext);
    }
    if (platform === 'win32') {
      const lower = ext.toLowerCase();
      if (!seenExt.has(lower)) {
        seenExt.add(lower);
        exts.push(lower);
      }
    }
  }
  for (const dir of pathVar.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const suffix = ext && !cmd.toLowerCase().endsWith(ext.toLowerCase()) ? ext : '';
      const candidate = pathImpl.join(dir, `${cmd}${suffix}`);
      try {
        if (existsFn(candidate) && (!resolvedStatFn || resolvedStatFn(candidate).isFile())) {
          return candidate;
        }
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

function pyrightCandidateDirs(home, env = process.env, platform = process.platform) {
  const pathImpl = pathForPlatform(platform);
  const dirs = [
    pathImpl.join(home, '.local', 'bin'),
    pathImpl.join(home, 'miniconda3', 'bin'),
    pathImpl.join(home, 'anaconda3', 'bin'),
    pathImpl.join(home, '.npm-global', 'bin'),
  ];
  if (platform === 'win32') {
    const appData = (env && env.APPDATA) || pathImpl.join(home, 'AppData', 'Roaming');
    dirs.push(
      pathImpl.join(home, 'miniconda3', 'Scripts'),
      pathImpl.join(home, 'anaconda3', 'Scripts'),
      pathImpl.join(appData, 'npm'),
    );
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  }
  return dirs;
}

function commonDevPathDirs(home, env = process.env, platform = process.platform) {
  const pathImpl = pathForPlatform(platform);
  if (platform === 'win32') {
    const appData = (env && env.APPDATA) || pathImpl.join(home, 'AppData', 'Roaming');
    return [
      pathImpl.join(home, '.cargo', 'bin'),
      pathImpl.join(home, '.local', 'bin'),
      pathImpl.join(home, 'go', 'bin'),
      pathImpl.join(home, 'miniconda3', 'Scripts'),
      pathImpl.join(home, 'anaconda3', 'Scripts'),
      pathImpl.join(appData, 'npm'),
    ];
  }
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    pathImpl.join(home, '.cargo', 'bin'),
    pathImpl.join(home, '.local', 'bin'),
    pathImpl.join(home, 'go', 'bin'),
    pathImpl.join(home, 'miniconda3', 'bin'),
    pathImpl.join(home, 'anaconda3', 'bin'),
    pathImpl.join(home, '.npm-global', 'bin'),
  ];
}

/**
 * Locate `pyright-langserver` on PATH, then in the usual Python/npm install
 * locations. Returns null when absent; setup then omits ASTROLABE_LSP_PYTHON
 * and the server falls back to its normal discovery.
 */
function detectPyright(
  env = process.env,
  {
    whichFn = whichOnPath,
    existsFn = fs.existsSync,
    home = os.homedir(),
    platform = process.platform,
  } = {},
) {
  const pathImpl = pathForPlatform(platform);
  const safeEnv = env && typeof env === 'object' ? env : {};
  const preset = safeEnv.ASTROLABE_LSP_PYTHON;
  if (preset && existsFn(preset)) return preset;

  const onPath = whichFn('pyright-langserver', safeEnv, { platform, existsFn });
  if (onPath) return onPath;

  const names =
    platform === 'win32'
      ? ['pyright-langserver.cmd', 'pyright-langserver.exe', 'pyright-langserver']
      : ['pyright-langserver'];
  for (const dir of pyrightCandidateDirs(home, safeEnv, platform)) {
    for (const name of names) {
      const candidate = pathImpl.join(dir, name);
      if (existsFn(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Build a GUI-safe LSP environment object (`PATH`, `ASTROLABE_LSP_TIMEOUT`,
 * and optional `ASTROLABE_LSP_PYTHON`).
 *
 * GUI apps (macOS Finder/Dock, Windows/Linux desktop launchers) often spawn
 * stdio MCP servers with a stripped PATH missing Homebrew / Cargo / Go /
 * Python / npm user bins. When `enrichPath` is true (or `extraPathDirs` is
 * explicitly provided), existing directories from `extraPathDirs` /
 * `commonDevPathDirs` are appended without duplicates. `PATH` is omitted
 * rather than set to `""` when no directories are present.
 */
function buildGuiLspEnv(
  env = process.env,
  {
    pyrightPath = null,
    extraPathDirs,
    home = null,
    existsFn = fs.existsSync,
    platform = process.platform,
    enrichPath = true,
  } = {},
) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const delimiter = platform === 'win32' ? ';' : ':';
  const rawPath = readPathEnv(safeEnv, platform);
  const parts = rawPath.split(delimiter).filter(Boolean);

  const seen = new Set();
  const outParts = [];

  for (const dir of parts) {
    const key = normalizePathKey(dir, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    outParts.push(dir);
  }

  let candidates = null;
  if (Array.isArray(extraPathDirs)) {
    candidates = extraPathDirs;
  } else if (enrichPath) {
    const effectiveHome = home || safeEnv.HOME || safeEnv.USERPROFILE || os.homedir();
    candidates = commonDevPathDirs(effectiveHome, safeEnv, platform);
  }

  if (candidates) {
    for (const dir of candidates) {
      if (typeof dir !== 'string' || !dir) continue;
      const key = normalizePathKey(dir, platform);
      if (seen.has(key)) continue;
      let present = false;
      try {
        present = Boolean(existsFn(dir));
      } catch {
        present = false;
      }
      if (present) {
        seen.add(key);
        outParts.push(dir);
      }
    }
  }

  const out = {};
  if (outParts.length > 0) {
    out.PATH = outParts.join(delimiter);
  }
  out.ASTROLABE_LSP_TIMEOUT = DEFAULT_LSP_TIMEOUT;
  if (pyrightPath) {
    out.ASTROLABE_LSP_PYTHON = pyrightPath;
  }
  return out;
}

module.exports = {
  DEFAULT_LSP_TIMEOUT,
  whichOnPath,
  pyrightCandidateDirs,
  commonDevPathDirs,
  detectPyright,
  buildGuiLspEnv,
};
