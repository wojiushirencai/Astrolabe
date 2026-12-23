'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createHash } = require('crypto');

const SERVER_NAME = 'astrolabe';
const DEFAULT_LSP_TIMEOUT = '300';
const L1_PLACEHOLDER = '{{INDEX_ROOT}}';

/**
 * Last-resort L1 text when the package was copied outside the monorepo and
 * `prepack` never materialized templates/cursor-l1.md. The canonical source
 * remains crates/astrolabe-mcp/contexts/cursor-l1.md; this keeps
 * `setup --scope=project` from crashing in a standalone checkout.
 */
const FALLBACK_L1_TEMPLATE = `Astrolabe provides indexed, symbol-aware code navigation for index_root: {{INDEX_ROOT}} (all 7 tools are read-only — batch independent calls in parallel in one turn).

Cursor exposes these MCP tools as \`astrolabe-resolve_contx\`, \`astrolabe-search_code\`, \`astrolabe-find_symbol\`, \`astrolabe-find_refs\`, \`astrolabe-goto_def\`, \`astrolabe-get_diag\`, and \`astrolabe-get_lang\`.

Route by intent (1 Astrolabe call replaces multi-turn Grep + Read):
- Unfamiliar area / multi-file task -> resolve_contx (import-graph ranked files & symbols)
- Symbol definition, signature, body, or file outline (query="*" + path_filter) -> find_symbol (returns bodies without full-file Read)
- Callers, usages, interface implementors, or rename checklist (dry_run_rename) -> find_refs (scope-aware; prefer over Grep for renames/refactors)
- Jump from a call/use site to its exact definition -> goto_def
- Literal/regex text search or counts (aggregate=top|dir|file, optional skip_comments/exclude; no scripts) -> search_code
- File syntax/type check ONLY when you cannot run build/tests -> get_diag (skip if build/tests pass, e.g. go test, cargo test)
- Check indexed languages, LSP readiness, or parse errors -> get_lang

Use built-in tools directly when appropriate:
- Read / Edit / Write: right before editing a known target file (host requires Read before Edit), for config/docs (Markdown, JSON, YAML, TOML), or for unindexed languages (empty search_code/find_symbol does not cover them — check get_lang).
- Grep / Glob: for unindexed file types or filename pattern matching.

Rules:
- When the last line says “Fully listed”, the listing is complete — answer from it; do not re-check with grep or re-query with other words.
- The index_root in results is that path; if it is not the repo you are editing, pass index_root or do not Read those paths.
- scoped comes from the import graph; syntactic from name matching.
- When a language server is missing, precise tools say so and suggest alternatives — do not install one yourself (see get_lang).
`;

/**
 * Cursor's hook matcher is a regex over the internal tool name. Cursor CLI
 * names MCP tools `astrolabe-find_symbol` (hyphen, server prefix); the
 * legacy `mcp__astrolabe__*` spelling is kept for older Cursor builds.
 */
const REMIND_MATCHER = 'Shell|Read|Grep|astrolabe-.*|mcp__astrolabe__.*';
const REMIND_ARGS = ['hooks', 'remind', '--client=cursor'];
const CLEANUP_ARGS = ['hooks', 'cleanup'];

function expandHome(value, home = os.homedir()) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === '~') return path.resolve(home);
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const rel = trimmed.slice(2).replace(/^[/\\]+/, '');
    return rel ? path.resolve(home, rel) : path.resolve(home);
  }
  return path.resolve(trimmed);
}

function readEnvDir(env, names, home = os.homedir()) {
  if (!env || typeof env !== 'object') return null;
  for (const name of names) {
    const raw = env[name];
    if (typeof raw === 'string' && raw.trim()) {
      return expandHome(raw, home);
    }
  }
  return null;
}

function resolveCursorConfigDir(home, env = process.env, configDir = null) {
  const explicit = expandHome(configDir, home);
  if (explicit) return explicit;
  return readEnvDir(env, ['CURSOR_CONFIG_DIR', 'CURSOR_HOME'], home) || path.join(home, '.cursor');
}

function resolveCursorHooksPath(home, env = process.env, configDir = null) {
  return path.join(resolveCursorConfigDir(home, env, configDir), 'hooks.json');
}

/** Quote a binary path so hook commands survive spaces and shell metacharacters. */
function quoteCommandPath(binPath, platform = process.platform) {
  if (!binPath) return 'astrolabe';
  if (platform === 'win32') {
    if (binPath.includes('"')) {
      throw new Error(`Invalid Windows binary path (contains double quote): ${binPath}`);
    }
    return /^[A-Za-z0-9_./:\\-]+$/.test(binPath) ? binPath : `"${binPath}"`;
  }
  if (/^[A-Za-z0-9_./:@%+,\-]+$/.test(binPath)) return binPath;
  return `'${binPath.replace(/'/g, `'\\''`)}'`;
}

function hookCommand(binPath, args, platform = process.platform) {
  return [quoteCommandPath(binPath, platform), ...args].join(' ');
}

function remindEntry(binPath, platform = process.platform) {
  return {
    command: hookCommand(binPath, REMIND_ARGS, platform),
    matcher: REMIND_MATCHER,
  };
}

function cleanupEntry(binPath, platform = process.platform) {
  return {
    command: hookCommand(binPath, CLEANUP_ARGS, platform),
  };
}

function entryCommand(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (typeof entry.command === 'string') return entry.command;
  const hooks = Array.isArray(entry.hooks) ? entry.hooks : [];
  for (const h of hooks) {
    if (h && typeof h.command === 'string') return h.command;
  }
  return '';
}

/**
 * Unquote a single shell executable token from a hook command. Supports
 * Windows double-quoted paths, unquoted paths (preserving backslashes), and
 * POSIX adjacent single-quoted / escaped-quote segments such as
 * `'/Users/o'\''neill/bin/astrolabe'`. Returns null if the token contains
 * unquoted whitespace, shell operators, or malformed quoting.
 */
function unquoteHookExecutable(executable) {
  if (typeof executable !== 'string' || !executable) return null;
  if (/^"([^"]*)"$/.test(executable)) {
    return executable.slice(1, -1);
  }
  if (/^[^\s"';&|<>`]+$/.test(executable)) {
    return executable;
  }
  const partRe = /'([^']*)'|\\(.)|([^\s'"\\;&|<>`]+)/gy;
  let out = '';
  let matched = 0;
  let match;
  while ((match = partRe.exec(executable)) !== null) {
    matched = partRe.lastIndex;
    if (match[1] !== undefined) out += match[1];
    else if (match[2] !== undefined) out += match[2];
    else out += match[3];
  }
  return matched === executable.length ? out : null;
}

function tokenizeHookPrefix(prefix, platform = process.platform) {
  if (typeof prefix !== 'string') return null;
  const tokens = [];
  let i = 0;
  const len = prefix.length;
  while (i < len) {
    while (i < len && /\s/.test(prefix[i])) i += 1;
    if (i >= len) break;
    let token = '';
    while (i < len && !/\s/.test(prefix[i])) {
      const ch = prefix[i];
      if (ch === "'") {
        const close = prefix.indexOf("'", i + 1);
        if (close === -1) return null;
        token += prefix.slice(i + 1, close);
        i = close + 1;
      } else if (ch === '"') {
        const close = prefix.indexOf('"', i + 1);
        if (close === -1) return null;
        token += prefix.slice(i + 1, close);
        i = close + 1;
      } else if (ch === '\\') {
        if (platform !== 'win32' && i + 1 < len && /[\s'"\\;&|<>`]/.test(prefix[i + 1])) {
          token += prefix[i + 1];
          i += 2;
        } else {
          token += ch;
          i += 1;
        }
      } else if (';&|<>`'.includes(ch)) {
        return null;
      } else {
        token += ch;
        i += 1;
      }
    }
    tokens.push(token);
  }
  return tokens;
}

function isAstrolabeNpxToken(token) {
  if (typeof token !== 'string' || !token) return false;
  if (token.startsWith('@')) {
    return /^@zlnap\/astrolabe(?:@[^\s]+)?$/i.test(token);
  }
  return /^(?:.*[/\\])?astrolabe(?:\.(?:exe|cmd|bat))?(?:@[^\s]+)?$/i.test(token);
}

function matchesAstrolabeExecutable(unquoted, binPath, platform = process.platform) {
  if (
    binPath &&
    (platform === 'win32'
      ? unquoted.toLowerCase() === binPath.toLowerCase()
      : unquoted === binPath)
  ) {
    return true;
  }
  return /^(?:.*[/\\])?astrolabe(?:\.(?:exe|cmd|bat))?$/i.test(unquoted);
}

function stripLeadingEnvTokens(tokens) {
  let idx = 0;
  while (idx < tokens.length) {
    const token = tokens[idx];
    if (token === 'env' || token === '/usr/bin/env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      idx += 1;
      continue;
    }
    break;
  }
  return tokens.slice(idx);
}

function isAstrolabeHookCommand(
  command,
  {
    subcommands = ['session-start', 'remind', 'cleanup', 'gc'],
    binPath = null,
    platform = process.platform,
  } = {},
) {
  if (typeof command !== 'string') return false;
  const match = command.match(/^\s*(.*?)\s+hooks\s+(session-start|remind|cleanup|gc)(?:\s|$)/);
  if (!match) return false;
  const allowed = Array.isArray(subcommands) ? subcommands : [subcommands];
  if (!allowed.includes(match[2])) return false;
  const executable = match[1];
  // Explicit --command paths may have arbitrary names. Otherwise only claim
  // the actual Astrolabe executable (or historical npx invocations), not another
  // program with similar args.
  if (binPath && executable === quoteCommandPath(binPath, platform)) {
    return true;
  }
  const unquoted = unquoteHookExecutable(executable);
  if (unquoted !== null) {
    return matchesAstrolabeExecutable(unquoted, binPath, platform);
  }
  const rawTokens = tokenizeHookPrefix(executable, platform);
  if (!rawTokens) return false;
  const tokens = stripLeadingEnvTokens(rawTokens);
  if (tokens.length === 0) return false;
  if (tokens.length === 1) {
    return matchesAstrolabeExecutable(tokens[0], binPath, platform);
  }
  if (!/^(?:.*[/\\])?npx(?:\.(?:exe|cmd|bat))?$/i.test(tokens[0])) return false;
  let endOfFlags = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!endOfFlags) {
      if (token === '--') {
        endOfFlags = true;
        continue;
      }
      if (token === '-p' || token === '--package') {
        if (i + 1 < tokens.length) {
          if (isAstrolabeNpxToken(tokens[i + 1])) return true;
          i += 1;
        }
        continue;
      }
      if (token.startsWith('--package=')) {
        if (isAstrolabeNpxToken(token.slice('--package='.length))) return true;
        continue;
      }
      if (token.startsWith('-')) {
        continue;
      }
    }
    return isAstrolabeNpxToken(token);
  }
  return false;
}

function isAstrolabeHook(entry, subcommand, binPath, platform = process.platform) {
  // Never replace a legacy group containing unrelated hooks as a whole.
  if (entry && !entry.command && Array.isArray(entry.hooks) && entry.hooks.length !== 1) {
    return false;
  }
  return isAstrolabeHookCommand(entryCommand(entry), {
    subcommands: [subcommand],
    binPath,
    platform,
  });
}

/**
 * Merge ~/.cursor/hooks.json (Cursor CLI native format: camelCase events,
 * flat command entries). Enforces --client=cursor, an absolute binary path,
 * and the documented matcher that includes Cursor's `astrolabe-*` MCP names
 * so counter resets work.
 */
function mergeCursorHooksFile(
  filePath,
  { create = true, existsFn = fs.existsSync, binPath = null, platform = process.platform } = {},
) {
  let created = false;
  let doc = {};
  if (existsFn(filePath)) {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
    doc = JSON.parse(raw);
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new Error(`${filePath} root must be a JSON object`);
    }
  } else if (!create) {
    return { skipped: true, reason: `missing ${filePath} (will not create)` };
  } else {
    created = true;
  }

  if (doc.version == null) doc.version = 1;
  if (!doc.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
    doc.hooks = {};
  }
  const hooks = doc.hooks;
  let replaced = false;

  // Collapse only standalone entries owned by Astrolabe. Mixed legacy groups
  // remain untouched, so unrelated hooks are never silently removed.
  function migrate(entries, subcommand, replacement) {
    const out = [];
    let inserted = false;
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!isAstrolabeHook(entry, subcommand, binPath, platform)) {
        out.push(entry);
      } else {
        replaced = true;
        if (!inserted) out.push(replacement);
        inserted = true;
      }
    }
    if (!inserted) out.push(replacement);
    return out;
  }
  const nextRemind = remindEntry(binPath, platform);
  const nextCleanup = cleanupEntry(binPath, platform);
  hooks.preToolUse = migrate(hooks.preToolUse, 'remind', nextRemind);
  hooks.sessionEnd = migrate(hooks.sessionEnd, 'cleanup', nextCleanup);

  return {
    filePath,
    doc,
    created,
    replaced,
    entryPreview: JSON.stringify(
      { version: doc.version, hooks: { preToolUse: [nextRemind], sessionEnd: [nextCleanup] } },
      null,
      2,
    ),
  };
}

function stripCursorHooksFile(
  filePath,
  { existsFn = fs.existsSync, binPath = null, platform = process.platform } = {},
) {
  if (!existsFn(filePath)) {
    return { skipped: true, reason: `missing ${filePath}` };
  }
  const text = fs.readFileSync(filePath, 'utf8');
  const raw = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const doc = JSON.parse(raw);
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error(`${filePath} root must be a JSON object`);
  }
  if (!doc.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
    return { skipped: true, reason: `no legacy Astrolabe hooks in ${filePath}` };
  }

  let changed = false;
  for (const event of Object.keys(doc.hooks)) {
    const entries = doc.hooks[event];
    if (!Array.isArray(entries)) continue;
    let eventChanged = false;
    const nextList = [];
    for (const entry of entries) {
      if (entry && typeof entry === 'object' && typeof entry.command === 'string') {
        if (isAstrolabeHookCommand(entry.command, { binPath, platform })) {
          changed = true;
          eventChanged = true;
          continue;
        }
      } else if (entry && typeof entry === 'object' && Array.isArray(entry.hooks)) {
        const remaining = entry.hooks.filter(
          (h) =>
            !isAstrolabeHookCommand(typeof h === 'string' ? h : h && h.command, {
              binPath,
              platform,
            }),
        );
        if (remaining.length !== entry.hooks.length) {
          changed = true;
          eventChanged = true;
          if (remaining.length > 0) {
            nextList.push({ ...entry, hooks: remaining });
          }
          continue;
        }
      }
      nextList.push(entry);
    }
    if (eventChanged) {
      if (nextList.length === 0) {
        delete doc.hooks[event];
      } else {
        doc.hooks[event] = nextList;
      }
    }
  }

  if (!changed) {
    return { skipped: true, reason: `no legacy Astrolabe hooks in ${filePath}` };
  }

  const remainingEvents = Object.keys(doc.hooks);
  const otherKeys = Object.keys(doc).filter((k) => k !== 'version' && k !== 'hooks');
  if (remainingEvents.length === 0 && otherKeys.length === 0) {
    return { filePath, deleted: true, created: false, replaced: true, doc: null };
  }
  if (remainingEvents.length === 0) {
    delete doc.hooks;
  }
  return { filePath, doc, deleted: false, created: false, replaced: true };
}

function gitTopLevel(dir, spawnFn) {
  try {
    const result = spawnFn('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (result && result.status === 0) {
      const top = String(result.stdout || '').trim();
      if (top) return path.resolve(top);
    }
  } catch {
    // git is optional; fall back to the .git walk below.
  }
  return null;
}

/**
 * Cursor-agent resolves the project root with `git rev-parse
 * --show-toplevel`, then falls back to cwd. Project-level `.cursor/mcp.json`,
 * rules and approvals must use that same root or the approval hash points at
 * a different project.
 */
/**
 * macOS exposes `/tmp` and `/var` through symlinks. Cursor/agent and Node's
 * `process.cwd()` report the physical path, so approvals and project-level
 * config must use the same form or the slug (and approval hash) miss.
 */
function canonicalizePath(input) {
  const abs = path.resolve(input);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    try {
      return fs.realpathSync(abs);
    } catch {
      return abs;
    }
  }
}

function resolveProjectRoot(startDir, { spawnFn = spawnSync } = {}) {
  const start = canonicalizePath(startDir || process.cwd());
  const top = gitTopLevel(start, spawnFn);
  if (top) return canonicalizePath(top);
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return canonicalizePath(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

/** Same slug Cursor uses under ~/.cursor/projects (non-alphanumerics -> -). */
function projectSlug(projectRoot) {
  return String(projectRoot)
    .replace(/[^a-zA-Z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function resolveCursorProjectDir(home, projectRoot, { env = process.env, configDir = null } = {}) {
  return path.join(
    resolveCursorConfigDir(home, env, configDir),
    'projects',
    projectSlug(canonicalizePath(projectRoot)),
  );
}

function resolveApprovalPath(home, projectRoot, opts) {
  return path.join(resolveCursorProjectDir(home, projectRoot, opts), 'mcp-approvals.json');
}

function resolveDisabledPath(home, projectRoot, opts) {
  return path.join(resolveCursorProjectDir(home, projectRoot, opts), 'mcp-disabled.json');
}

function whichOnPath(cmd, env = process.env) {
  const pathVar = env.PATH || env.Path || '';
  const exts =
    process.platform === 'win32'
      ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];
  for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const suffix = ext && !cmd.toLowerCase().endsWith(ext.toLowerCase()) ? ext : '';
      const candidate = path.join(dir, `${cmd}${suffix}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

function pyrightCandidateDirs(home, env, platform) {
  const dirs = [
    path.join(home, '.local', 'bin'),
    path.join(home, 'miniconda3', 'bin'),
    path.join(home, 'anaconda3', 'bin'),
    path.join(home, '.npm-global', 'bin'),
  ];
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    dirs.push(path.join(appData, 'npm'));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  }
  return dirs;
}

/**
 * Locate `pyright-langserver` on PATH, then in the usual Python/npm install
 * locations. Returns null when absent; setup then omits ASTROLABE_LSP_PYTHON
 * and the server falls back to its normal discovery.
 */
function detectPyright(
  env = process.env,
  { whichFn = whichOnPath, existsFn = fs.existsSync, home = os.homedir(), platform = process.platform } = {},
) {
  const preset = env.ASTROLABE_LSP_PYTHON;
  if (preset && existsFn(preset)) return preset;

  const onPath = whichFn('pyright-langserver', env);
  if (onPath) return onPath;

  const names =
    platform === 'win32'
      ? ['pyright-langserver.cmd', 'pyright-langserver.exe', 'pyright-langserver']
      : ['pyright-langserver'];
  for (const dir of pyrightCandidateDirs(home, env, platform)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (existsFn(candidate)) return candidate;
    }
  }
  return null;
}

function buildCursorEnv(env = process.env, { pyrightPath = null } = {}) {
  const out = {
    PATH: env.PATH || env.Path || '',
    ASTROLABE_LSP_TIMEOUT: DEFAULT_LSP_TIMEOUT,
  };
  if (pyrightPath) out.ASTROLABE_LSP_PYTHON = pyrightPath;
  return out;
}

function cursorServerEntry({
  binPath,
  projectRoot = null,
  env = process.env,
  pyrightPath = null,
  includeCwd = false,
} = {}) {
  const entry = {
    type: 'stdio',
    command: binPath,
    args: ['.', '--context=cursor'],
    env: buildCursorEnv(env, { pyrightPath }),
  };
  if (includeCwd && projectRoot) entry.cwd = projectRoot;
  return entry;
}

function resolveL1TemplatePath({ existsFn = fs.existsSync } = {}) {
  const candidates = [];
  if (process.env.ASTROLABE_CURSOR_L1) {
    candidates.push(path.resolve(process.env.ASTROLABE_CURSOR_L1));
  }
  // Packed npm tarball (prepack copies the crate source here).
  candidates.push(path.join(__dirname, 'templates', 'cursor-l1.md'));
  // Source tree / tests.
  candidates.push(
    path.resolve(__dirname, '../../../../../crates/astrolabe-mcp/contexts/cursor-l1.md'),
  );
  return candidates.find((candidate) => existsFn(candidate)) || null;
}

function loadL1Template({ existsFn = fs.existsSync, readFileFn = fs.readFileSync } = {}) {
  const templatePath = resolveL1TemplatePath({ existsFn });
  if (!templatePath) return FALLBACK_L1_TEMPLATE;
  return readFileFn(templatePath, 'utf8');
}

const MAX_LISTED_CHILDREN = 12;
const SINGLE_REPO_INDEX_RULE =
  '- The index_root in results is that path; if it is not the repo you are editing, pass index_root or do not Read those paths.';
const MULTI_PROJECT_INDEX_RULE =
  '- Single-child results report index_root as that child repo; cross-child search_code reports index_root as the workspace parent with <sub-repo>/<rel> paths. Pass index_root only for a git repo outside this workspace (never pass the multi-project parent directory).';

function pathsEqual(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Discover direct non-hidden child git repositories under `projectRoot`,
 * matching `crates/astrolabe-mcp/src/root.rs`:
 * - Walks upward to filesystem root; if `projectRoot` or any ancestor
 *   (excluding `home`, which defaults to `os.homedir()`) contains `.git`,
 *   returns `[]`.
 * - Otherwise returns deduplicated, lexicographically sorted basenames of the
 *   canonicalized target paths of direct non-hidden subdirectories containing
 *   `.git` (file or directory).
 */
function discoverChildGitRepos(projectRoot, { home = os.homedir() } = {}) {
  if (!projectRoot) return [];
  const root = canonicalizePath(projectRoot);
  const homeDir = home ? canonicalizePath(home) : null;

  let current = root;
  for (;;) {
    const isHome = Boolean(homeDir && pathsEqual(current, homeDir));
    if (!isHome && fs.existsSync(path.join(current, '.git'))) {
      return [];
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const seen = new Set();
  const children = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const childPath = path.join(root, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(childPath).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    if (fs.existsSync(path.join(childPath, '.git'))) {
      let canonicalChild;
      try {
        canonicalChild = fs.realpathSync(childPath);
      } catch {
        canonicalChild = childPath;
      }
      const name = path.basename(canonicalChild) || entry.name;
      if (!seen.has(name)) {
        seen.add(name);
        children.push(name);
      }
    }
  }
  children.sort();
  return children;
}

function formatChildList(children, maxListed = MAX_LISTED_CHILDREN) {
  const names = children.slice(0, maxListed).map((child) => {
    const s = String(child);
    return path.basename(s) || s;
  });
  let out = names.join(', ');
  if (children.length > maxListed) {
    const extra = children.length - maxListed;
    out = out ? `${out} and ${extra} more` : `and ${extra} more`;
  }
  return out;
}

function applyMultiProjectCursorL1(body, root, children) {
  const childList = formatChildList(children, MAX_LISTED_CHILDREN);
  const header = `Astrolabe is attached to a multi-project workspace at ${root} (the parent directory is not indexed as one tree; all 7 tools are read-only — batch independent calls in parallel in one turn).`;
  const block = [
    `Multi-project workspace (${children.length} git sub-repos: ${childList}):`,
    '- Cross-repo search: search_code with omitted root or root="*" searches across all git sub-repos (resident indexed + bounded on-disk scan); results report <sub-repo>/<rel> paths usable directly in find_symbol/find_refs/goto_def/get_diag/Read.',
    '- Single sub-repo (indexed, symbol-aware): pass root="<sub-repo>" or a path/path_filter starting with "<sub-repo>/" (or absolute path under it); when root is set, omit the <sub-repo>/ prefix in path/path_filter. The query string is not a routing hint. Up to 3 sub-repos stay resident at once — narrow to the relevant sub-repo instead of fanning out across every child; once 1 sub-repo is active, non-search tools default to that sole resident sub-repo.',
    `- Non-git sibling dirs under ${root} are not indexed; use built-in Grep/Read for them (or pass index_root if marked with .astrolabe/project.yml).`,
  ].join('\n');
  const normalized = body.replace(/\r\n/g, '\n');
  const splitIdx = normalized.indexOf('\n\n');
  const rest = splitIdx === -1 ? '' : normalized.slice(splitIdx + 2);
  const updatedRest = rest.replace(SINGLE_REPO_INDEX_RULE, MULTI_PROJECT_INDEX_RULE);
  return updatedRest ? `${header}\n\n${block}\n\n${updatedRest}` : `${header}\n\n${block}`;
}

function renderCursorRules(arg1, options = {}) {
  let template;
  let projectRoot;
  let children;
  let home;
  if (arg1 && typeof arg1 === 'object') {
    ({ template, projectRoot, children, home } = arg1);
    if (children === undefined && options && options.children !== undefined) {
      children = options.children;
    }
    if (home === undefined && options && options.home !== undefined) {
      home = options.home;
    }
  } else {
    projectRoot = arg1;
    ({ template, children, home } = options || {});
  }
  const tpl = template !== undefined ? template : loadL1Template();
  const root = canonicalizePath(projectRoot);
  let body = String(tpl).split(L1_PLACEHOLDER).join(root).trim();
  const resolvedChildren =
    children !== undefined
      ? children
      : projectRoot
        ? discoverChildGitRepos(root, home !== undefined ? { home } : undefined)
        : [];
  if (Array.isArray(resolvedChildren) && resolvedChildren.length >= 2) {
    body = applyMultiProjectCursorL1(body, root, resolvedChildren);
  }
  const frontmatter = [
    '---',
    'description: Astrolabe MCP code intelligence for Cursor. Prefer astrolabe-* tools over Grep/Read for code discovery, references, and navigation.',
    'alwaysApply: true',
    '---',
    '',
    '',
  ].join('\n');
  return `${frontmatter}${body}\n`;
}

function mergeRulesFile(filePath, text, { existsFn = fs.existsSync } = {}) {
  const existed = existsFn(filePath);
  let previous = null;
  if (existed) previous = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
  return {
    filePath,
    text,
    created: !existed,
    replaced: existed && previous !== text,
    unchanged: existed && previous === text,
  };
}

function readJsonArray(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : null;
  } catch {
    return null;
  }
}

/** Match Cursor CLI's effective stdio object, not the raw registration.
 * Optional fields stay absent; type/envFile/enabledTools are stripped. cwd and
 * startupTimeoutSec participate in approvals. Keep field order in sync with
 * Cursor's command/args/env/cwd/startupTimeoutSec normalization.
 */
function normalizeCursorServer(server, env = process.env) {
  if (!server || typeof server.command !== 'string' || (server.type !== undefined && server.type !== 'stdio')) return null;
  const rawEnv = server.env;
  if (rawEnv !== undefined && (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv) ||
      Object.values(rawEnv).some((v) => typeof v !== 'string'))) return null;
  const expand = (text, lookup) => text.replace(
    /\$\{(?:env:([A-Za-z_][A-Za-z0-9_]*)|([^:}]+)(?::-([^}]*))?)\}/g,
    (original, explicit, name, fallback) => lookup(explicit || name) ?? (explicit ? original : fallback ?? original),
  );
  const effectiveEnv = Object.fromEntries(Object.entries(rawEnv || {}).map(([key, value]) => [
    key, expand(value, (name) => name === key ? env[name] : rawEnv[name] ?? env[name]),
  ]));
  const lookup = (name) => effectiveEnv[name] ?? env[name];
  const out = { command: expand(server.command, lookup) };
  if (server.args !== undefined) {
    if (!Array.isArray(server.args) || server.args.some((v) => typeof v !== 'string')) return null;
    out.args = server.args.map((v) => expand(v, lookup));
  }
  if (rawEnv !== undefined) out.env = effectiveEnv;
  if (server.cwd !== undefined) {
    if (typeof server.cwd !== 'string') return null;
    out.cwd = expand(server.cwd, lookup);
  }
  if (server.startupTimeoutSec !== undefined && Number.isInteger(server.startupTimeoutSec) &&
      server.startupTimeoutSec >= 0) out.startupTimeoutSec = server.startupTimeoutSec;
  return out;
}

function approvalKey(projectRoot, server, serverName = SERVER_NAME, env = process.env) {
  const normalized = normalizeCursorServer(server, env);
  if (!projectRoot || !normalized) return null;
  const hash = createHash('sha256')
    .update(JSON.stringify({ path: canonicalizePath(projectRoot), server: normalized }))
    .digest('hex').slice(0, 16);
  return `${serverName}-${hash}`;
}

function checkApprovalFile(filePath, { projectRoot, server, serverName = SERVER_NAME, env = process.env } = {}) {
  const entries = readJsonArray(filePath);
  const expectedKey = approvalKey(projectRoot, server, serverName, env);
  const approved = Boolean(expectedKey && entries && entries.includes(expectedKey));
  return { filePath, exists: entries !== null, approved, expectedKey, entries: entries || [] };
}

function effectiveCursorConfig(home, projectRoot, { env = process.env, configDir = null, mcpConfigPath = null } = {}) {
  const projectPath = path.join(projectRoot, '.cursor', 'mcp.json');
  const globalPath = path.join(resolveCursorConfigDir(home, env, configDir), 'mcp.json');
  const read = (filePath) => {
    try {
      const doc = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { error: 'invalid JSON object' };
      const found = doc.mcpServers && Object.hasOwn(doc.mcpServers, SERVER_NAME);
      return { found: Boolean(found), server: found ? doc.mcpServers[SERVER_NAME] : null };
    } catch (error) {
      return error.code === 'ENOENT' ? { found: false } : { error: 'unreadable or invalid JSON' };
    }
  };
  // Invalid project configuration must not turn a global approval into a successful check.
  if (mcpConfigPath) {
    const overridePath = expandHome(mcpConfigPath, home);
    const override = read(overridePath);
    if (override.error) {
      return { source: 'mcp-config', filePath: overridePath, error: override.error, server: null };
    }
    if (override.found) {
      const project = read(projectPath);
      const global = read(globalPath);
      return {
        source: 'mcp-config',
        filePath: overridePath,
        server: override.server,
        shadowsGlobal: Boolean(project.found || global.found),
      };
    }
  }
  const project = read(projectPath);
  const global = read(globalPath);
  if (project.error) return { source: 'project', filePath: projectPath, error: project.error, server: null };
  if (project.found) return {
    source: 'project', filePath: projectPath, server: project.server,
    shadowsGlobal: Boolean(global.found),
  };
  return {
    source: global.found ? 'global' : null,
    filePath: globalPath,
    server: global.server || null,
    ...(global.error ? { error: global.error } : {}),
  };
}

function currentServer(
  home,
  projectRoot,
  { env = process.env, configDir = null, mcpConfigPath = null } = {},
) {
  return effectiveCursorConfig(home, projectRoot, { env, configDir, mcpConfigPath }).server;
}

/** Read only: no binary resolution/download, subprocesses or approval writes.
 * Never return the server env (it can contain credentials).
 */
function inspectCursorConfig(home, projectRoot, env = process.env, { configDir = null, mcpConfigPath = null } = {}) {
  const root = canonicalizePath(projectRoot);
  const effective = effectiveCursorConfig(home, root, { env, configDir, mcpConfigPath });
  const normalized = normalizeCursorServer(effective.server, env);
  const approval = checkApprovalFile(resolveApprovalPath(home, root), {
    projectRoot: root, server: effective.server, env,
  });
  const disabled = readJsonArray(resolveDisabledPath(home, root));
  const disabledMatch = Boolean(disabled && (disabled.includes(SERVER_NAME) ||
    (approval.expectedKey && disabled.includes(approval.expectedKey))));
  return {
    projectRoot: root, source: effective.source, filePath: effective.filePath,
    shadowsGlobal: Boolean(effective.shadowsGlobal), valid: Boolean(normalized && !effective.error),
    command: normalized ? normalized.command : null, args: normalized ? normalized.args || [] : [],
    approval: approval.approved ? 'current-config-approved' : 'current-config-not-approved',
    disabled: disabledMatch,
    ...(effective.error ? { error: effective.error } : {}),
    note: 'Reads standard project/global MCP files only; managed/enterprise and session overrides are not inspected. Approval state is reported, never changed.',
  };
}

function removeAstrolabeFromDisabled(
  filePath,
  { existsFn = fs.existsSync, serverName = SERVER_NAME } = {},
) {
  if (!existsFn(filePath)) {
    return { filePath, skipped: true, changed: false, doc: null };
  }
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`${filePath} must contain a JSON array`);
  }
  const doc = parsed.filter((item) =>
    !(typeof item === 'string' && (item === serverName ||
      (item.startsWith(`${serverName}-`) && /^[a-f0-9]+$/i.test(item.slice(serverName.length + 1))))),
  );
  return { filePath, skipped: false, changed: doc.length !== parsed.length, doc };
}

function approvalEnv(env, home, configDir = null) {
  const out = { ...env };
  // cursor-agent reads approvals relative to the user's home; mirror --home
  // so tests (and portable installs) write into the same tree setup targets.
  if (home) {
    out.HOME = home;
    if (process.platform === 'win32') out.USERPROFILE = home;
  }
  const hasCustomConfigDir = Boolean(
    expandHome(configDir, home) || readEnvDir(env, ['CURSOR_CONFIG_DIR', 'CURSOR_HOME'], home),
  );
  if (hasCustomConfigDir) {
    out.CURSOR_CONFIG_DIR = resolveCursorConfigDir(home, env, configDir);
  }
  return out;
}

function quoteForWindowsCmd(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

/**
 * Node >= 18.20/20.12 refuses to spawn `.cmd`/`.bat` without a shell
 * (CVE-2024-27980). cursor-agent installs as `cursor-agent.cmd` on Windows,
 * so route that case through cmd.exe with a quoted command line; everything
 * else spawns directly. The timeout prevents a first-run self-update from
 * hanging setup forever.
 */
function spawnCursorAgent(spawnFn, agent, args, { cwd, env }, platform = process.platform) {
  const options = {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  };
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(agent)) {
    return spawnFn(
      [quoteForWindowsCmd(agent), ...args].join(' '),
      [],
      { ...options, shell: true },
    );
  }
  return spawnFn(agent, args, options);
}

/**
 * Run `cursor-agent mcp enable astrolabe` from the project root. Cursor
 * silently skips unapproved project MCP servers, so this is the difference
 * between "tools exist" and "the model can see them".
 */
function enableCursorApproval({
  home,
  projectRoot,
  env = process.env,
  configDir = null,
  mcpConfigPath = null,
  whichFn = whichOnPath,
  spawnFn = spawnSync,
  existsFn = fs.existsSync,
  platform = process.platform,
} = {}) {
  const root = canonicalizePath(projectRoot);
  const approvalPath = resolveApprovalPath(home, root, { env, configDir });
  const disabledPath = resolveDisabledPath(home, root, { env, configDir });

  let disabled = null;
  try {
    disabled = removeAstrolabeFromDisabled(disabledPath, { existsFn });
  } catch (error) {
    disabled = { filePath: disabledPath, error: error.message, changed: false };
  }

  const agent = whichFn('cursor-agent', env);
  if (!agent) {
    return {
      available: false,
      approval: checkApprovalFile(approvalPath, {
        projectRoot: root,
        server: currentServer(home, root, { env, configDir, mcpConfigPath }),
        env,
      }),
      disabled,
      root,
      approvalPath,
    };
  }

  const result = spawnCursorAgent(
    spawnFn,
    agent,
    ['mcp', 'enable', SERVER_NAME],
    { cwd: root, env: approvalEnv(env, home, configDir) },
    platform,
  );
  const approval = checkApprovalFile(approvalPath, {
    projectRoot: root,
    server: currentServer(home, root, { env, configDir, mcpConfigPath }),
    env,
  });
  if (result.status !== 0 || result.error || result.signal) approval.approved = false;
  return {
    available: true,
    agent,
    root,
    approvalPath,
    approval,
    disabled,
    status: result.status,
    signal: result.signal || null,
    stdout: String(result.stdout || '').trim(),
    stderr: String(result.stderr || '').trim(),
    error: result.error ? result.error.message : null,
  };
}

module.exports = {
  SERVER_NAME,
  DEFAULT_LSP_TIMEOUT,
  L1_PLACEHOLDER,
  REMIND_MATCHER,
  REMIND_ARGS,
  CLEANUP_ARGS,
  FALLBACK_L1_TEMPLATE,
  spawnCursorAgent,
  expandHome,
  readEnvDir,
  resolveCursorConfigDir,
  resolveCursorHooksPath,
  quoteCommandPath,
  unquoteHookExecutable,
  isAstrolabeHookCommand,
  isAstrolabeHook,
  hookCommand,
  remindEntry,
  cleanupEntry,
  mergeCursorHooksFile,
  stripCursorHooksFile,
  resolveProjectRoot,
  canonicalizePath,
  projectSlug,
  resolveCursorProjectDir,
  resolveApprovalPath,
  resolveDisabledPath,
  detectPyright,
  buildCursorEnv,
  cursorServerEntry,
  resolveL1TemplatePath,
  loadL1Template,
  discoverChildGitRepos,
  formatChildList,
  renderCursorRules,
  mergeRulesFile,
  normalizeCursorServer,
  effectiveCursorConfig,
  inspectCursorConfig,
  approvalKey,
  checkApprovalFile,
  removeAstrolabeFromDisabled,
  approvalEnv,
  enableCursorApproval,
};
