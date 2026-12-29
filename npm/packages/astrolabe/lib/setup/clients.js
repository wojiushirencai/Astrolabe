'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const opencodeMod = require('./opencode');
const dshMod = require('./dsh');
const claudeCodeMod = require('./claude-code');
const codebuddyMod = require('./codebuddy');
const grokMod = require('./grok');
const kimicodeMod = require('./kimicode');
const zcodeMod = require('./zcode');
const cursorMod = require('./cursor');
const antigravityMod = require('./antigravity');
const lspEnvMod = require('./lsp-env');
const {
  mergeServerEntry,
  mergeTomlSection,
  findTomlSection,
  findTomlSectionEnd,
} = require('./merge-entry');
const { expandHome, readEnvDir } = cursorMod;
const PACKAGE_NAME = '@zlnap/astrolabe';
const SERVER_NAME = 'astrolabe';

/** Keep in sync with crates/astrolabe-mcp/src/lib.rs CATALOG_TOOL_NAMES. */
const CATALOG_TOOL_NAMES = [
  'search_code',
  'find_symbol',
  'resolve_contx',
  'get_diag',
  'find_refs',
  'goto_def',
  'get_lang',
];

/**
 * Call-time aliases from crates/astrolabe-mcp/src/compat.rs TOOL_ALIASES.
 * Setup / allowlists advertise short catalog names only; these map legacy
 * allowlist entries onto short names. Server-side tools/call aliases stay.
 */
const LEGACY_TOOL_ALIASES = {
  resolve_context: 'resolve_contx',
  ast_resolve_contx: 'resolve_contx',
  ast_context: 'resolve_contx',
  get_diagnostics: 'get_diag',
  ast_get_diag: 'get_diag',
  ast_diag: 'get_diag',
  get_languages: 'get_lang',
  ast_get_lang: 'get_lang',
  ast_langs: 'get_lang',
  ast_lang: 'get_lang',
  find_references: 'find_refs',
  ast_find_ref: 'find_refs',
  ast_find_refs: 'find_refs',
  goto_definition: 'goto_def',
  ast_goto_def: 'goto_def',
  ast_def: 'goto_def',
  ast_search_code: 'search_code',
  ast_search: 'search_code',
  ast_find_symbol: 'find_symbol',
  ast_symbol: 'find_symbol',
};

function which(cmd, env = process.env) {
  const pathVar = env.PATH || env.Path || '';
  const parts = pathVar.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];
  for (const dir of parts) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + (ext && !cmd.toLowerCase().endsWith(ext.toLowerCase()) ? ext : ''));
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function appSupport(...parts) {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', ...parts);
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, ...parts);
  }
  return path.join(os.homedir(), '.config', ...parts);
}

function resolveLaunch({ context, native, commandOverride }) {
  if (commandOverride) {
    const args = ['.'];
    if (context) args.push(`--context=${context}`);
    return { command: commandOverride, args };
  }
  if (native) {
    const args = ['.'];
    if (context) args.push(`--context=${context}`);
    return { command: 'astrolabe', args };
  }
  const args = ['-y', PACKAGE_NAME, '.'];
  if (context) args.push(`--context=${context}`);
  return { command: 'npx', args };
}

function resolveGuiLspEnv({ env = process.env, home = os.homedir(), pyrightPath = undefined } = {}) {
  const resolvedPyright =
    pyrightPath === undefined
      ? lspEnvMod.detectPyright(env, { whichFn: which, home })
      : pyrightPath;
  return lspEnvMod.buildGuiLspEnv(env, {
    pyrightPath: resolvedPyright,
    home,
  });
}

function jsonServerEntry(launch, { typed = false, env = null } = {}) {
  const entry = { command: launch.command, args: launch.args };
  if (typed) entry.type = 'stdio';
  if (env && typeof env === 'object' && !Array.isArray(env) && Object.keys(env).length > 0) {
    entry.env = { ...env };
  }
  return entry;
}

function mergeJsonMcpFile(filePath, entry, { create = true, mergeOptions } = {}) {
  let doc = {};
  let created = false;
  if (exists(filePath)) {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    doc = raw.trim() === '' ? {} : JSON.parse(raw);
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new Error(`${filePath} root must be a JSON object`);
    }
  } else if (!create) {
    return { skipped: true, reason: `missing ${filePath} (will not create)` };
  } else {
    created = true;
  }
  if (!doc.mcpServers || typeof doc.mcpServers !== 'object' || Array.isArray(doc.mcpServers)) {
    doc.mcpServers = {};
  }
  const had = Object.prototype.hasOwnProperty.call(doc.mcpServers, SERVER_NAME);
  const existing = had ? doc.mcpServers[SERVER_NAME] : null;
  const merged = mergeServerEntry(existing, entry, mergeOptions);
  doc.mcpServers[SERVER_NAME] = merged;
  return { doc, entry: merged, created, replaced: had, filePath };
}

function mergeClaudeJson(filePath, entry) {
  // ~/.claude.json is a large user settings file; only touch mcpServers.astrolabe.
  return mergeJsonMcpFile(filePath, entry, { create: true });
}

/**
 * Append or replace [mcp_servers.astrolabe] in Codex / Grok config.toml
 * without a TOML dependency. Updates command/args while preserving comments,
 * inline env, timeout keys, custom keys inside [mcp_servers.astrolabe], and
 * any [mcp_servers.astrolabe.env] sub-table untouched.
 */
function mergeCodexToml(filePath, launch) {
  const managedLines = [
    `command = ${tomlString(launch.command)}`,
    `args = ${tomlStringArray(launch.args)}`,
  ];
  const freshBlock = [
    `[mcp_servers.${SERVER_NAME}]`,
    ...managedLines,
    '',
  ].join('\n');

  let created = false;
  let text = '';
  if (exists(filePath)) {
    text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  } else {
    created = true;
    text = '';
  }

  const found = findTomlSection(text, `mcp_servers.${SERVER_NAME}`);
  let next;
  let replaced = false;
  if (found) {
    replaced = true;
    const existingBody = text.slice(found.bodyStart, found.sectionEnd);
    const mergedBody = mergeTomlSection(existingBody, managedLines);
    const block = `${found.headerLine}\n${mergedBody}\n`;
    const beforeRaw = text.slice(0, found.headerStart).replace(/\s*$/, '');
    const before = beforeRaw ? `${beforeRaw}\n\n` : '';
    const rest = text.slice(found.sectionEnd).replace(/^\s*/, '');
    next = `${before}${block}${rest ? `\n${rest}` : ''}`;
  } else {
    const trimmed = text.replace(/\s*$/, '');
    next = trimmed ? `${trimmed}\n\n${freshBlock}` : freshBlock;
  }
  return { text: next, created, replaced, filePath };
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

function tomlStringArray(values) {
  return `[${values.map((v) => tomlString(v)).join(', ')}]`;
}

function backupFile(filePath) {
  if (!exists(filePath)) return null;
  const real = fs.realpathSync(filePath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${real}.bak-${stamp}`;
  fs.copyFileSync(real, backup);
  return backup;
}

function writeTextAtomic(filePath, contents) {
  let dest = filePath;
  let mode = null;
  if (exists(filePath)) {
    dest = fs.realpathSync(filePath);
    mode = fs.statSync(dest).mode & 0o7777;
  }
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(dest)}.${process.pid}.${Date.now()}.tmp`);
  const payload = contents === '' || contents.endsWith('\n') ? contents : `${contents}\n`;
  fs.writeFileSync(tmp, payload, {
    encoding: 'utf8',
    mode: mode ?? 0o600,
  });
  if (mode !== null) {
    try {
      fs.chmodSync(tmp, mode);
    } catch {
      // best effort
    }
  }
  fs.renameSync(tmp, dest);
}

function writeJsonAtomic(filePath, value) {
  writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Rewrite Cursor IDE allowlist entries so Astrolabe tools use short catalog
 * names only. Legacy long / ast_* names are migrated in place; non-Astrolabe
 * entries are preserved. Then ensure every catalog short name is present.
 */
function migrateIdeAllowlist(existing, extras) {
  const seen = new Set();
  const list = [];
  const legacyNames = [];
  let migrated = 0;

  for (const item of existing) {
    if (typeof item !== 'string') {
      list.push(item);
      continue;
    }
    const colon = item.indexOf(':');
    if (colon <= 0) {
      if (!seen.has(item)) {
        seen.add(item);
        list.push(item);
      }
      continue;
    }
    const server = item.slice(0, colon);
    let tool = item.slice(colon + 1);
    if (server !== SERVER_NAME) {
      if (!seen.has(item)) {
        seen.add(item);
        list.push(item);
      }
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(LEGACY_TOOL_ALIASES, tool)) {
      legacyNames.push(tool);
      tool = LEGACY_TOOL_ALIASES[tool];
      migrated += 1;
    }
    const next = `${SERVER_NAME}:${tool}`;
    if (seen.has(next)) continue;
    seen.add(next);
    list.push(next);
  }

  let added = 0;
  for (const item of extras) {
    if (seen.has(item)) continue;
    seen.add(item);
    list.push(item);
    added += 1;
  }
  return {
    list,
    added,
    migrated,
    legacyNames: [...new Set(legacyNames)],
  };
}

/**
 * Inspect an existing Cursor mcpAllowlist without writing.
 * status: missing | short-ok | needs-migrate | empty
 */
function checkCursorAllowlist(home, { env = process.env, configDir = null } = {}) {
  const permissionsPath = path.join(
    cursorMod.resolveCursorConfigDir(home, env, configDir),
    'permissions.json',
  );
  if (!exists(permissionsPath)) {
    return {
      filePath: permissionsPath,
      status: 'missing',
      legacyNames: [],
      shortPresent: 0,
      message: 'no permissions.json yet; setup will write short catalog names only',
    };
  }
  let doc;
  try {
    const raw = fs.readFileSync(permissionsPath, 'utf8').replace(/^\uFEFF/, '');
    doc = raw.trim() === '' ? {} : JSON.parse(raw);
  } catch (error) {
    return {
      filePath: permissionsPath,
      status: 'error',
      legacyNames: [],
      shortPresent: 0,
      message: `cannot parse permissions.json: ${error.message}`,
    };
  }
  const existing = Array.isArray(doc && doc.mcpAllowlist) ? doc.mcpAllowlist : [];
  const legacyNames = [];
  let shortPresent = 0;
  for (const item of existing) {
    if (typeof item !== 'string' || !item.startsWith(`${SERVER_NAME}:`)) continue;
    const tool = item.slice(SERVER_NAME.length + 1);
    if (Object.prototype.hasOwnProperty.call(LEGACY_TOOL_ALIASES, tool)) {
      legacyNames.push(tool);
    } else if (CATALOG_TOOL_NAMES.includes(tool)) {
      shortPresent += 1;
    }
  }
  const uniqueLegacy = [...new Set(legacyNames)];
  let status = 'short-ok';
  let message = `allowlist already uses short names (${shortPresent}/${CATALOG_TOOL_NAMES.length} catalog entries)`;
  if (uniqueLegacy.length > 0) {
    status = 'needs-migrate';
    message =
      `allowlist still lists legacy long names (${uniqueLegacy.join(', ')}); ` +
      'setup will rewrite them to short catalog names (server tools/call aliases stay)';
  } else if (shortPresent === 0 && existing.length === 0) {
    status = 'empty';
    message = 'mcpAllowlist is empty; setup will add short catalog names';
  } else if (shortPresent === 0) {
    status = 'empty';
    message = 'no Astrolabe short names in mcpAllowlist; setup will add them';
  }
  return { filePath: permissionsPath, status, legacyNames: uniqueLegacy, shortPresent, message };
}

function mergeCursorPermissions(
  home,
  { dryRun = false, yes = false, env = process.env, configDir = null } = {},
) {
  const permissionsPath = path.join(
    cursorMod.resolveCursorConfigDir(home, env, configDir),
    'permissions.json',
  );
  const extras = CATALOG_TOOL_NAMES.map((name) => `${SERVER_NAME}:${name}`);
  let doc = {};
  let created = false;
  if (exists(permissionsPath)) {
    const raw = fs.readFileSync(permissionsPath, 'utf8').replace(/^\uFEFF/, '');
    doc = raw.trim() === '' ? {} : JSON.parse(raw);
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new Error(`${permissionsPath} root must be a JSON object`);
    }
  } else {
    created = true;
  }
  const existing = Array.isArray(doc.mcpAllowlist) ? doc.mcpAllowlist : [];
  const { list, added, migrated, legacyNames } = migrateIdeAllowlist(existing, extras);
  doc.mcpAllowlist = list;
  return {
    filePath: permissionsPath,
    doc,
    created,
    added,
    migrated,
    legacyNames,
    total: list.length,
    dryRun,
    yes,
  };
}

function resolveHookBinPath({ binPath = null, launch = null, env = process.env } = {}) {
  if (binPath) return binPath;
  if (launch && launch.command && launch.command !== 'npx' && launch.command !== 'astrolabe') {
    return launch.command;
  }
  return which('astrolabe', env);
}

function normalizeComparablePath(filePath, platform = process.platform) {
  const abs = path.resolve(filePath);
  const pathImpl = platform === 'win32' ? path.win32 : path;
  let resolved = abs;
  try {
    resolved = fs.realpathSync(abs);
  } catch {
    let cur = abs;
    const tail = [];
    for (;;) {
      const parent = pathImpl.dirname(cur);
      if (parent === cur) {
        resolved = abs;
        break;
      }
      tail.unshift(pathImpl.basename(cur));
      cur = parent;
      try {
        const realParent = fs.realpathSync(cur);
        resolved = pathImpl.join(realParent, ...tail);
        break;
      } catch {
        // keep walking up to the nearest existing ancestor
      }
    }
  }
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sameComparablePath(a, b, platform = process.platform) {
  if (!a || !b) return false;
  return normalizeComparablePath(a, platform) === normalizeComparablePath(b, platform);
}

function normalizeExplicitHooks(hooksConfigPaths, home) {
  if (!Array.isArray(hooksConfigPaths) || hooksConfigPaths.length === 0) return [];
  const seen = new Set();
  const out = [];
  for (const raw of hooksConfigPaths) {
    const expanded = expandHome(raw, home);
    if (!expanded) continue;
    const key = normalizeComparablePath(expanded);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(expanded);
  }
  return out;
}

function resolveHooksPaths(hooksConfigPaths, defaultPath, home) {
  const normalized = normalizeExplicitHooks(hooksConfigPaths, home);
  return dedupePaths([defaultPath, ...normalized]);
}

function dedupePaths(paths, platform = process.platform) {
  const seen = new Set();
  const out = [];
  for (const p of paths) {
    if (!p) continue;
    const key = normalizeComparablePath(p, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

function assertNoHooksConfigOverride(clientId, hooksConfigPaths) {
  if (
    Array.isArray(hooksConfigPaths) &&
    hooksConfigPaths.some((p) => typeof p === 'string' && p.trim().length > 0)
  ) {
    throw new Error(
      `--hooks-config/--settings is not supported for MCP-only client "${clientId}"`,
    );
  }
}

function assertDistinctMcpAndHooksPaths(clientId, mcpFilePath, hooksPaths) {
  if (!mcpFilePath || !Array.isArray(hooksPaths)) return;
  for (const hp of hooksPaths) {
    if (hp && sameComparablePath(mcpFilePath, hp)) {
      throw new Error(
        `${clientId}: --mcp-config (${mcpFilePath}) and --hooks-config/--settings (${hp}) must not point to the same file`,
      );
    }
  }
}

function resolveCodexDir(home, env = process.env, configDir = null) {
  const explicit = expandHome(configDir, home);
  if (explicit) return explicit;
  return readEnvDir(env, ['CODEX_HOME'], home) || path.join(home, '.codex');
}

function resolveWindsurfDir(home, env = process.env, configDir = null) {
  const explicit = expandHome(configDir, home);
  if (explicit) return explicit;
  const windsurfDir = readEnvDir(env, ['WINDSURF_CONFIG_DIR'], home);
  if (windsurfDir) return windsurfDir;
  const codeiumDir = readEnvDir(env, ['CODEIUM_CONFIG_DIR'], home);
  if (codeiumDir) {
    if (
      exists(path.join(codeiumDir, 'windsurf')) &&
      !exists(path.join(codeiumDir, 'mcp_config.json'))
    ) {
      return path.join(codeiumDir, 'windsurf');
    }
    return codeiumDir;
  }
  return path.join(home, '.codeium', 'windsurf');
}

function resolveContinueDir(home, env = process.env, configDir = null) {
  const explicit = expandHome(configDir, home);
  if (explicit) return explicit;
  return readEnvDir(env, ['CONTINUE_GLOBAL_DIR'], home) || path.join(home, '.continue');
}

function vscodeExtensionSettingsPath(
  home,
  env = process.env,
  configDir = null,
  extId,
  fileName,
  platform = process.platform,
) {
  const explicit = expandHome(configDir, home);
  const envDir = !explicit ? readEnvDir(env, ['VSCODE_USER_DATA_DIR'], home) : null;
  const customRoot = explicit || envDir;
  if (customRoot) {
    if (exists(path.join(customRoot, 'globalStorage')) && !exists(path.join(customRoot, 'User'))) {
      return path.join(customRoot, 'globalStorage', extId, 'settings', fileName);
    }
    return path.join(customRoot, 'User', 'globalStorage', extId, 'settings', fileName);
  }
  if (platform === 'darwin') {
    return path.join(
      home,
      'Library',
      'Application Support',
      'Code',
      'User',
      'globalStorage',
      extId,
      'settings',
      fileName,
    );
  }
  if (platform === 'win32') {
    const base = (env && env.APPDATA) || path.join(home, 'AppData', 'Roaming');
    return path.join(base, 'Code', 'User', 'globalStorage', extId, 'settings', fileName);
  }
  const xdgConfig = readEnvDir(env, ['XDG_CONFIG_HOME'], home);
  const base = xdgConfig || path.join(home, '.config');
  return path.join(base, 'Code', 'User', 'globalStorage', extId, 'settings', fileName);
}

function clineSettingsPath(
  home,
  env = process.env,
  configDir = null,
  platform = process.platform,
) {
  return vscodeExtensionSettingsPath(
    home,
    env,
    configDir,
    'saoudrizwan.claude-dev',
    'cline_mcp_settings.json',
    platform,
  );
}

function rooSettingsPath(
  home,
  env = process.env,
  configDir = null,
  platform = process.platform,
) {
  return vscodeExtensionSettingsPath(
    home,
    env,
    configDir,
    'rooveterinaryinc.roo-cline',
    'mcp_settings.json',
    platform,
  );
}

/**
 * @typedef {object} ClientDef
 * @property {string} id
 * @property {string} label
 * @property {string|null} context
 * @property {boolean} guiHost
 * @property {(home: string, env?: NodeJS.ProcessEnv) => { detected: boolean, evidence: string[] }} detect
 * @property {(ctx: object) => object} plan
 */

/** @type {ClientDef[]} */
const CLIENTS = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    context: 'claude-code',
    guiHost: false,
    detect(home, env = process.env) {
      const evidence = [];
      const customDir = claudeCodeMod.resolveClaudeConfigDir(home, env);
      const mcpPath = claudeCodeMod.resolveClaudeMcpPath(home, env);
      const dirPath = customDir || path.join(home, '.claude');
      if (which('claude', env)) evidence.push('claude on PATH');
      if (exists(mcpPath)) evidence.push(customDir ? mcpPath : '~/.claude.json');
      if (exists(dirPath)) evidence.push(customDir ? dirPath : '~/.claude/');
      return { detected: evidence.length > 0, evidence };
    },
    plan({
      home,
      launch,
      alwaysLoad = true,
      binPath = null,
      projectRoot = null,
      explicitProject = false,
      scope = 'global',
      removeHooks = false,
      env = process.env,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const explicitHooks = normalizeExplicitHooks(hooksConfigPaths, home);
      const filePath = explicitMcp || claudeCodeMod.resolveClaudeMcpPath(home, env, explicitConfigDir);
      const discoveredSettings = claudeCodeMod.discoverClaudeSettingsPaths(home, {
        existsFn: exists,
        env,
        configDir: explicitConfigDir,
      });
      const settingsPaths = dedupePaths([...discoveredSettings, ...explicitHooks]);
      if (!removeHooks) {
        assertDistinctMcpAndHooksPaths('claude-code', filePath, settingsPaths);
      }
      const entry = jsonServerEntry(launch, { typed: true });
      if (alwaysLoad !== false) {
        entry.alwaysLoad = true;
      }
      const hookBinPath = resolveHookBinPath({ binPath, launch, env });
      const steps = [];
      if (!removeHooks) {
        steps.push({
          kind: 'json-mcp',
          filePath,
          entry,
          summary: `merge mcpServers.astrolabe into ${filePath}`,
          apply() {
            const result = mergeClaudeJson(filePath, entry);
            if (result.skipped) return result;
            return { ...result, write: () => writeJsonAtomic(filePath, result.doc) };
          },
        });
      }
      for (const settingsPath of settingsPaths) {
        steps.push({
          kind: 'claude-code-hooks-cleanup',
          filePath: settingsPath,
          summary: `strip legacy Astrolabe hooks from ${settingsPath}`,
          apply() {
            const result = claudeCodeMod.stripClaudeCodeHooksSettings(settingsPath, {
              existsFn: exists,
              binPath: hookBinPath,
            });
            if (result.skipped) return result;
            return { ...result, write: () => writeJsonAtomic(settingsPath, result.doc) };
          },
        });
      }
      return {
        kind: removeHooks ? 'claude-code-hooks-cleanup' : 'claude-code',
        filePath: removeHooks ? settingsPaths[0] : filePath,
        entry: removeHooks ? undefined : entry,
        summary: removeHooks
          ? `strip legacy Astrolabe hooks from ${settingsPaths.join(', ')}`
          : `merge mcpServers.astrolabe into ${filePath} (and strip legacy hooks)`,
        steps,
        apply() {
          const results = [];
          for (const step of steps) {
            const applied = step.apply();
            if (!applied.skipped && !applied.write && applied.doc) {
              const fp = applied.filePath;
              applied.write = () => writeJsonAtomic(fp, applied.doc);
            }
            results.push(applied);
          }
          const warnings = [];
          if (
            (scope === 'project' || explicitProject) &&
            projectRoot &&
            !sameComparablePath(projectRoot, home)
          ) {
            const findings = claudeCodeMod.inspectClaudeProjectHooks(projectRoot, {
              existsFn: exists,
              binPath: hookBinPath,
            });
            for (const f of findings) {
              if (settingsPaths.some((sp) => sameComparablePath(sp, f.filePath))) continue;
              warnings.push(
                `Warning: ${f.filePath} contains legacy Astrolabe hooks (${f.events.join(', ')}) (read-only check; not modified). Run: astrolabe setup --clients=claude-code --settings ${JSON.stringify(f.filePath)} --yes`,
              );
            }
          }
          const nonSkipped = results.filter((r) => !r.skipped);
          if (removeHooks && nonSkipped.length === 0) {
            return {
              skipped: true,
              reason: 'no legacy Astrolabe hooks found',
              results,
              warnings,
            };
          }
          const primary = nonSkipped[0] || results[0];
          return {
            ...primary,
            entry: removeHooks ? undefined : primary.entry || entry,
            results,
            warnings,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'cursor',
    label: 'Cursor',
    context: 'cursor',
    guiHost: true,
    detect(home, env = process.env) {
      const evidence = [];
      const cursorDir = cursorMod.resolveCursorConfigDir(home, env);
      const hasCustom = Boolean(readEnvDir(env, ['CURSOR_CONFIG_DIR', 'CURSOR_HOME'], home));
      if (which('cursor', env)) evidence.push('cursor on PATH');
      if (exists(cursorDir)) evidence.push(hasCustom ? cursorDir : '~/.cursor/');
      if (process.platform === 'darwin' && exists('/Applications/Cursor.app')) {
        evidence.push('/Applications/Cursor.app');
      }
      return { detected: evidence.length > 0, evidence };
    },
    plan({
      home,
      launch,
      projectRoot = null,
      cursorBinPath = null,
      binPath: hookBinOverride = null,
      env = process.env,
      pyrightPath = undefined,
      detected = true,
      scope = 'global',
      explicitProject = false,
      removeHooks = false,
      cursorCommandExplicit = false,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const cursorDir = cursorMod.resolveCursorConfigDir(home, env, explicitConfigDir);
      const globalMcpPath = explicitMcp || path.join(cursorDir, 'mcp.json');
      const defaultHooksPath = cursorMod.resolveCursorHooksPath(home, env, explicitConfigDir);
      const baseHooksPaths = resolveHooksPaths(hooksConfigPaths, defaultHooksPath, home);
      const canonicalProjectRoot = projectRoot ? cursorMod.canonicalizePath(projectRoot) : null;
      const hooksPathsList = [...baseHooksPaths];
      if (
        (scope === 'project' || explicitProject) &&
        canonicalProjectRoot &&
        !sameComparablePath(canonicalProjectRoot, home)
      ) {
        hooksPathsList.push(path.join(canonicalProjectRoot, '.cursor', 'hooks.json'));
      }
      const hooksPaths = dedupePaths(hooksPathsList);
      const projectScope = scope === 'project';

      if (removeHooks) {
        const stripBinPath =
          cursorBinPath || resolveHookBinPath({ binPath: hookBinOverride, launch, env });
        const steps = hooksPaths.map((hp) => ({
          kind: 'cursor-hooks-cleanup',
          filePath: hp,
          summary: `strip legacy Astrolabe hooks from ${hp}`,
          apply() {
            const result = cursorMod.stripCursorHooksFile(hp, {
              existsFn: exists,
              binPath: stripBinPath,
            });
            if (result.skipped) return result;
            return {
              ...result,
              write: result.deleted
                ? () => fs.rmSync(hp, { force: true })
                : () => writeJsonAtomic(hp, result.doc),
            };
          },
        }));
        return {
          kind: 'cursor-hooks-cleanup',
          filePath: hooksPaths[0],
          summary: `strip legacy Astrolabe hooks from ${hooksPaths.join(', ')}`,
          steps,
          apply() {
            const results = steps.map((s) => s.apply());
            const nonSkipped = results.filter((r) => !r.skipped);
            if (nonSkipped.length === 0) {
              return {
                skipped: true,
                reason: 'no legacy Astrolabe hooks found',
                results,
              };
            }
            const primary = nonSkipped[0];
            return {
              ...primary,
              results,
              write: () => {
                for (const r of results) {
                  if (!r.skipped && r.write) r.write();
                }
              },
            };
          },
        };
      }

      {
        const earlyMcpPath =
          explicitMcp ||
          (projectScope
            ? canonicalProjectRoot
              ? path.join(canonicalProjectRoot, '.cursor', 'mcp.json')
              : null
            : globalMcpPath);
        if (earlyMcpPath) {
          assertDistinctMcpAndHooksPaths('cursor', earlyMcpPath, hooksPaths);
        }
      }
      if (!detected) {
        return {
          kind: 'cursor',
          filePath: globalMcpPath,
          summary: 'Cursor not detected; skipping Cursor config, rules and approvals',
          apply() {
            return {
              skipped: true,
              reason: 'Cursor not detected (install Cursor or cursor-agent, then re-run setup)',
            };
          },
        };
      }
      const root = canonicalProjectRoot || cursorMod.resolveProjectRoot(process.cwd());
      const projectMcpPath = explicitMcp || path.join(root, '.cursor', 'mcp.json');
      const primaryPath = projectScope ? projectMcpPath : globalMcpPath;
      assertDistinctMcpAndHooksPaths('cursor', primaryPath, hooksPaths);
      // Absolute native binary: a bare `astrolabe`/`npx` command depends on the
      // client's PATH and silently fails on hooks and on stdio spawn.
      const binPath =
        cursorBinPath || (cursorCommandExplicit ? null : which('astrolabe', env));
      if (!binPath) {
        return {
          kind: 'cursor',
          filePath: globalMcpPath,
          summary: 'Cursor skipped: could not resolve an absolute astrolabe binary',
          apply() {
            return {
              skipped: true,
              reason: 'could not resolve an absolute astrolabe binary (pass --command=/abs/path/astrolabe)',
            };
          },
        };
      }
      const rulesPath = path.join(root, '.cursor', 'rules', 'astrolabe.mdc');
      const resolvedPyright =
        pyrightPath === undefined
          ? lspEnvMod.detectPyright(env, { whichFn: which, home })
          : pyrightPath;
      const projectEntry = cursorMod.cursorServerEntry({
        binPath,
        projectRoot: root,
        env,
        pyrightPath: resolvedPyright,
        includeCwd: true,
        home,
        enrichPath: true,
      });
      const globalEntry = cursorMod.cursorServerEntry({
        binPath,
        env,
        pyrightPath: resolvedPyright,
        includeCwd: false,
        home,
        enrichPath: true,
      });
      const steps = [];
      if (projectScope) {
        steps.push({
          kind: 'json-mcp',
          filePath: projectMcpPath,
          summary: `merge mcpServers.astrolabe into ${projectMcpPath} (absolute binary, cwd ${root}, env PATH/ASTROLABE_LSP_TIMEOUT)`,
          apply() {
            const result = mergeJsonMcpFile(projectMcpPath, projectEntry, { create: true });
            return {
              ...result,
              write: () => writeJsonAtomic(projectMcpPath, result.doc),
            };
          },
        });
        steps.push({
          kind: 'cursor-rules',
          filePath: rulesPath,
          summary: `write ${rulesPath} (frontmatter alwaysApply: true; body from the shared MCP L1 source)`,
          apply() {
            const text = cursorMod.renderCursorRules({
              template: cursorMod.loadL1Template(),
              projectRoot: root,
              home,
            });
            const result = cursorMod.mergeRulesFile(rulesPath, text, { existsFn: exists });
            return { ...result, write: () => writeTextAtomic(rulesPath, result.text) };
          },
        });
      } else {
        steps.push({
          kind: 'json-mcp',
          filePath: globalMcpPath,
          summary: `merge mcpServers.astrolabe into ${globalMcpPath} (absolute binary, env PATH/ASTROLABE_LSP_TIMEOUT)`,
          apply() {
            const result = mergeJsonMcpFile(globalMcpPath, globalEntry, { create: true });
            return {
              ...result,
              write: () => writeJsonAtomic(globalMcpPath, result.doc),
            };
          },
        });
      }
      const stripBinPath = binPath || hookBinOverride;
      for (const hp of hooksPaths) {
        steps.push({
          kind: 'cursor-hooks-cleanup',
          filePath: hp,
          summary: `strip legacy Astrolabe hooks from ${hp}`,
          apply() {
            const result = cursorMod.stripCursorHooksFile(hp, {
              existsFn: exists,
              binPath: stripBinPath,
            });
            if (result.skipped) return result;
            return {
              ...result,
              write: result.deleted
                ? () => fs.rmSync(hp, { force: true })
                : () => writeJsonAtomic(hp, result.doc),
            };
          },
        });
      }
      const primaryEntry = projectScope ? projectEntry : globalEntry;
      return {
        kind: 'cursor',
        filePath: primaryPath,
        entry: primaryEntry,
        summary: projectScope
          ? `project ${projectMcpPath} (absolute binary, cwd=project root, env)` +
            `; rules ${rulesPath} (explicit --scope=project)`
          : `global ${globalMcpPath} (absolute binary, env)`,
        steps,
        apply() {
          const results = [];
          for (const step of steps) {
            results.push(step.apply());
          }
          const primary = results.find((r) => !r.skipped) || results[0];
          return {
            ...primary,
            entry: primary.entry || primaryEntry,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'codex',
    label: 'Codex',
    context: 'codex',
    guiHost: false,
    detect(home, env = process.env) {
      const evidence = [];
      const dir = resolveCodexDir(home, env);
      const hasCustom = Boolean(readEnvDir(env, ['CODEX_HOME'], home));
      if (which('codex', env)) evidence.push('codex on PATH');
      if (exists(dir)) evidence.push(hasCustom ? dir : '~/.codex/');
      return { detected: evidence.length > 0, evidence };
    },
    plan({ home, launch, removeHooks = false, env = process.env, configDir = null, mcpConfigPath = null, hooksConfigPaths = null }) {
      assertNoHooksConfigOverride('codex', hooksConfigPaths);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const filePath = explicitMcp || path.join(resolveCodexDir(home, env, configDir), 'config.toml');
      if (removeHooks) {
        return {
          kind: 'codex-toml',
          filePath,
          summary: 'MCP-only client (no legacy hooks)',
          apply() {
            return { skipped: true, reason: 'MCP-only client (no legacy hooks)' };
          },
        };
      }
      return {
        kind: 'codex-toml',
        filePath,
        summary: `merge [mcp_servers.astrolabe] into ${filePath}`,
        apply() {
          const result = mergeCodexToml(filePath, launch);
          return { ...result, write: () => writeTextAtomic(filePath, result.text) };
        },
      };
    },
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    context: null,
    guiHost: true,
    detect(home, env = process.env) {
      const evidence = [];
      const dir = resolveWindsurfDir(home, env);
      const hasCustom = Boolean(
        readEnvDir(env, ['WINDSURF_CONFIG_DIR', 'CODEIUM_CONFIG_DIR'], home),
      );
      if (which('windsurf', env)) evidence.push('windsurf on PATH');
      if (exists(dir)) evidence.push(hasCustom ? dir : '~/.codeium/windsurf/');
      if (process.platform === 'darwin' && exists('/Applications/Windsurf.app')) {
        evidence.push('/Applications/Windsurf.app');
      }
      return { detected: evidence.length > 0, evidence };
    },
    plan({ home, launch, removeHooks = false, env = process.env, pyrightPath = undefined, configDir = null, mcpConfigPath = null, hooksConfigPaths = null }) {
      assertNoHooksConfigOverride('windsurf', hooksConfigPaths);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const filePath =
        explicitMcp || path.join(resolveWindsurfDir(home, env, configDir), 'mcp_config.json');
      if (removeHooks) {
        return {
          kind: 'json-mcp',
          filePath,
          summary: 'MCP-only client (no legacy hooks)',
          apply() {
            return { skipped: true, reason: 'MCP-only client (no legacy hooks)' };
          },
        };
      }
      const entry = jsonServerEntry(launch, {
        env: resolveGuiLspEnv({ env, home, pyrightPath }),
      });
      return {
        kind: 'json-mcp',
        filePath,
        entry,
        summary: `merge mcpServers.astrolabe into ${filePath}`,
        apply() {
          const result = mergeJsonMcpFile(filePath, entry, { create: true });
          return { ...result, write: () => writeJsonAtomic(filePath, result.doc) };
        },
      };
    },
  },
  {
    id: 'cline',
    label: 'Cline (VS Code)',
    context: null,
    guiHost: true,
    detect(home, env = process.env) {
      const evidence = [];
      const settings = clineSettingsPath(home, env);
      if (exists(settings)) evidence.push(settings);
      else if (exists(path.dirname(settings))) evidence.push(path.dirname(settings));
      return { detected: evidence.length > 0, evidence };
    },
    plan({ home, launch, removeHooks = false, env = process.env, pyrightPath = undefined, configDir = null, mcpConfigPath = null, hooksConfigPaths = null }) {
      assertNoHooksConfigOverride('cline', hooksConfigPaths);
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const filePath = explicitMcp || clineSettingsPath(home, env, explicitConfigDir);
      if (removeHooks) {
        return {
          kind: 'json-mcp',
          filePath,
          summary: 'MCP-only client (no legacy hooks)',
          apply() {
            return { skipped: true, reason: 'MCP-only client (no legacy hooks)' };
          },
        };
      }
      const entry = jsonServerEntry(launch, {
        env: resolveGuiLspEnv({ env, home, pyrightPath }),
      });
      return {
        kind: 'json-mcp',
        filePath,
        entry,
        summary: `merge mcpServers.astrolabe into ${filePath}`,
        apply() {
          // Only create when the extension settings dir already exists (or explicit override).
          const create =
            exists(path.dirname(filePath)) ||
            exists(filePath) ||
            Boolean(explicitConfigDir || explicitMcp);
          const result = mergeJsonMcpFile(filePath, entry, { create });
          if (result.skipped) return result;
          return { ...result, write: () => writeJsonAtomic(filePath, result.doc) };
        },
      };
    },
  },
  {
    id: 'roo',
    label: 'Roo Code (VS Code)',
    context: null,
    guiHost: true,
    detect(home, env = process.env) {
      const evidence = [];
      const settings = rooSettingsPath(home, env);
      if (exists(settings)) evidence.push(settings);
      else if (exists(path.dirname(settings))) evidence.push(path.dirname(settings));
      return { detected: evidence.length > 0, evidence };
    },
    plan({ home, launch, removeHooks = false, env = process.env, pyrightPath = undefined, configDir = null, mcpConfigPath = null, hooksConfigPaths = null }) {
      assertNoHooksConfigOverride('roo', hooksConfigPaths);
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const filePath = explicitMcp || rooSettingsPath(home, env, explicitConfigDir);
      if (removeHooks) {
        return {
          kind: 'json-mcp',
          filePath,
          summary: 'MCP-only client (no legacy hooks)',
          apply() {
            return { skipped: true, reason: 'MCP-only client (no legacy hooks)' };
          },
        };
      }
      const entry = jsonServerEntry(launch, {
        env: resolveGuiLspEnv({ env, home, pyrightPath }),
      });
      return {
        kind: 'json-mcp',
        filePath,
        entry,
        summary: `merge mcpServers.astrolabe into ${filePath}`,
        apply() {
          const create =
            exists(path.dirname(filePath)) ||
            exists(filePath) ||
            Boolean(explicitConfigDir || explicitMcp);
          const result = mergeJsonMcpFile(filePath, entry, { create });
          if (result.skipped) return result;
          return { ...result, write: () => writeJsonAtomic(filePath, result.doc) };
        },
      };
    },
  },
  {
    id: 'continue',
    label: 'Continue',
    context: null,
    guiHost: true,
    detect(home, env = process.env) {
      const evidence = [];
      const dir = resolveContinueDir(home, env);
      const hasCustom = Boolean(readEnvDir(env, ['CONTINUE_GLOBAL_DIR'], home));
      if (exists(dir)) evidence.push(hasCustom ? dir : '~/.continue/');
      return { detected: evidence.length > 0, evidence };
    },
    plan({ home, launch, removeHooks = false, env = process.env, pyrightPath = undefined, configDir = null, mcpConfigPath = null, hooksConfigPaths = null }) {
      assertNoHooksConfigOverride('continue', hooksConfigPaths);
      // Continue's primary config is YAML; MCP servers for the IDE extension
      // commonly live in ~/.continue/mcpServers/astrolabe.yaml or mcp.json.
      // We write the documented JSON mcpServers shape to ~/.continue/mcp.json
      // (merge-only) which matches INSTALL_GUIDE examples.
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const dir = resolveContinueDir(home, env, explicitConfigDir);
      const filePath = explicitMcp || path.join(dir, 'mcp.json');
      if (removeHooks) {
        return {
          kind: 'json-mcp',
          filePath,
          summary: 'MCP-only client (no legacy hooks)',
          apply() {
            return { skipped: true, reason: 'MCP-only client (no legacy hooks)' };
          },
        };
      }
      const entry = jsonServerEntry(launch, {
        env: resolveGuiLspEnv({ env, home, pyrightPath }),
      });
      return {
        kind: 'json-mcp',
        filePath,
        entry,
        summary: `merge mcpServers.astrolabe into ${filePath}`,
        apply() {
          const create = exists(dir) || exists(filePath) || Boolean(explicitConfigDir || explicitMcp);
          const result = mergeJsonMcpFile(filePath, entry, { create });
          if (result.skipped) return result;
          return { ...result, write: () => writeJsonAtomic(filePath, result.doc) };
        },
      };
    },
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    aliases: [],
    context: null,
    guiHost: false,
    detect(home, env = process.env) {
      return opencodeMod.detectOpenCode(home, env, { whichFn: which, existsFn: exists });
    },
    plan({
      home,
      launch,
      removeHooks = false,
      projectRoot = null,
      explicitProject = false,
      scope = 'global',
      env = process.env,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const filePath = explicitMcp || opencodeMod.resolveOpenCodeConfigPath(home, exists, env, explicitConfigDir);
      const basePluginPaths = resolveHooksPaths(
        hooksConfigPaths,
        opencodeMod.resolveOpenCodePluginPath(home, env, explicitConfigDir),
        home,
      );
      const pluginPathsList = [...basePluginPaths];
      if (
        (scope === 'project' || explicitProject) &&
        projectRoot &&
        !sameComparablePath(projectRoot, home)
      ) {
        pluginPathsList.push(path.join(projectRoot, '.opencode', 'plugins', 'astrolabe-guard.ts'));
      }
      const pluginPaths = dedupePaths(pluginPathsList);
      if (!removeHooks) {
        assertDistinctMcpAndHooksPaths('opencode', filePath, pluginPaths);
      }
      const steps = [];
      if (!removeHooks) {
        steps.push({
          kind: 'opencode-mcp',
          filePath,
          summary: `merge mcp.astrolabe into ${filePath} (OpenCode V1/V2/mcpServers auto-detect)`,
          apply() {
            const result = opencodeMod.mergeOpenCodeMcpFile(filePath, launch, { create: true, existsFn: exists });
            if (result.skipped) return result;
            return {
              ...result,
              write: () => writeTextAtomic(filePath, result.text),
            };
          },
        });
      }
      for (const pluginFilePath of pluginPaths) {
        steps.push({
          kind: 'opencode-plugin-cleanup',
          filePath: pluginFilePath,
          summary: `remove legacy guard plugin ${pluginFilePath}`,
          apply() {
            const result = opencodeMod.stripOpenCodeGuardPluginFile(pluginFilePath, { existsFn: exists });
            if (result.skipped) return result;
            return {
              ...result,
              write: () => fs.rmSync(pluginFilePath, { force: true }),
            };
          },
        });
      }
      // Primary plan surface remains the MCP file; legacy plugins are cleaned automatically
      return {
        kind: removeHooks ? 'opencode-plugin-cleanup' : 'opencode',
        filePath: removeHooks ? pluginPaths[0] : filePath,
        summary: removeHooks
          ? `remove legacy guard plugin ${pluginPaths.join(', ')}`
          : `${steps[0].summary} (and clean legacy guard plugin)`,
        steps,
        apply() {
          const results = [];
          for (const step of steps) {
            const applied = step.apply();
            if (applied.skipped) {
              results.push(applied);
              continue;
            }
            if (!applied.write && applied.text !== undefined) {
              const fp = applied.filePath;
              const contents = applied.text;
              applied.write = () => writeTextAtomic(fp, contents);
            }
            results.push(applied);
          }
          const nonSkipped = results.filter((r) => !r.skipped);
          if (removeHooks && nonSkipped.length === 0) {
            return {
              skipped: true,
              reason: 'no legacy Astrolabe guard plugin found',
              results,
            };
          }
          const primary = nonSkipped[0] || results[0];
          return {
            ...primary,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'deepseek-harness',
    label: 'DeepSeek Harness (DSH)',
    aliases: ['dsh', 'dev-studio-cli'],
    context: null,
    guiHost: false,
    detect(home, env = process.env) {
      return dshMod.detectDsh(home, env, { existsFn: exists });
    },
    plan({ home, env = process.env, configDir = null, mcpConfigPath = null, hooksConfigPaths = null }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      if (explicitMcp) {
        throw new Error(
          '--mcp-config is not supported for deepseek-harness (MCP servers are configured per-repo in the DSH UI)',
        );
      }
      const defaultPatchPath = dshMod.resolveDshPatchPath(home, env, explicitConfigDir);
      const patchPaths = resolveHooksPaths(hooksConfigPaths, defaultPatchPath, home);
      const patchPath = patchPaths[0];
      const installDirs = dshMod.findExistingDshPluginInstallDirs(home, exists, env, explicitConfigDir);
      return {
        kind: 'dsh-guard-cleanup',
        filePath: patchPath,
        summary: `clean legacy astrolabe-dsh-guard from ${patchPaths.join(', ')} and profile node_modules`,
        apply() {
          const patchResults = [];
          for (const pp of patchPaths) {
            const patch = dshMod.stripDshCordisPatch(pp, { existsFn: exists });
            if (patch.skipped) {
              patchResults.push(patch);
            } else {
              patchResults.push({
                ...patch,
                write: () => writeTextAtomic(patch.filePath, patch.text),
              });
            }
          }
          const dirResults = installDirs.map((dir) => ({
            filePath: null,
            dirPath: dir,
            isDirectory: true,
            skipBackup: true,
            deleted: true,
            created: false,
            replaced: true,
            write: () => {
              try {
                if (fs.lstatSync(dir).isSymbolicLink()) {
                  fs.unlinkSync(dir);
                  return;
                }
              } catch {
                // Missing path; fall through to force rmSync
              }
              fs.rmSync(dir, { recursive: true, force: true });
            },
          }));
          const results = [...patchResults, ...dirResults];
          const nonSkippedPatches = patchResults.filter((p) => !p.skipped);
          if (nonSkippedPatches.length === 0 && installDirs.length === 0) {
            return {
              skipped: true,
              reason: 'no legacy astrolabe-dsh-guard found',
              results,
            };
          }
          const primary = nonSkippedPatches[0] || dirResults[0];
          return {
            ...primary,
            removedDirs: installDirs,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'codebuddy',
    label: 'Codebuddy',
    aliases: [],
    context: null,
    guiHost: false,
    detect(home, env = process.env) {
      return codebuddyMod.detectCodebuddy(home, env, { whichFn: which, existsFn: exists });
    },
    plan({
      home,
      launch,
      removeHooks = false,
      binPath = null,
      env = process.env,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const dir = codebuddyMod.resolveCodebuddyConfigDir(home, env, explicitConfigDir);
      const hasCustomDir = Boolean(
        explicitConfigDir ||
          readEnvDir(env, ['CODEBUDDY_CONFIG_DIR', 'CODEBUDDY_HOME'], home),
      );
      const mcpPath = explicitMcp || codebuddyMod.resolveCodebuddyMcpPath(home, exists, env, explicitConfigDir);
      const settingsPaths = resolveHooksPaths(
        hooksConfigPaths,
        codebuddyMod.resolveCodebuddySettingsPath(home, env, explicitConfigDir),
        home,
      );
      if (!removeHooks) {
        assertDistinctMcpAndHooksPaths('codebuddy', mcpPath, settingsPaths);
      }
      const hookBinPath = resolveHookBinPath({ binPath, launch, env });
      const entry = jsonServerEntry(launch, { typed: true });
      const steps = [];
      if (!removeHooks) {
        steps.push({
          kind: 'json-mcp',
          filePath: mcpPath,
          summary: `merge mcpServers.astrolabe into ${mcpPath}`,
          apply() {
            const create =
              exists(dir) ||
              exists(mcpPath) ||
              (!hasCustomDir && exists(path.join(home, '.codebuddy.json'))) ||
              hasCustomDir ||
              Boolean(explicitMcp);
            const result = mergeJsonMcpFile(mcpPath, entry, { create });
            if (result.skipped) return result;
            return { ...result, write: () => writeJsonAtomic(mcpPath, result.doc) };
          },
        });
      }
      for (const settingsPath of settingsPaths) {
        steps.push({
          kind: 'codebuddy-hooks-cleanup',
          filePath: settingsPath,
          summary: `strip legacy Astrolabe hooks from ${settingsPath}`,
          apply() {
            const result = codebuddyMod.stripCodebuddyHooksSettings(settingsPath, {
              existsFn: exists,
              binPath: hookBinPath,
            });
            if (result.skipped) return result;
            return { ...result, write: () => writeJsonAtomic(settingsPath, result.doc) };
          },
        });
      }
      return {
        kind: removeHooks ? 'codebuddy-hooks-cleanup' : 'codebuddy',
        filePath: removeHooks ? settingsPaths[0] : mcpPath,
        summary: removeHooks
          ? `strip legacy Astrolabe hooks from ${settingsPaths.join(', ')}`
          : `${steps[0].summary} (and strip legacy hooks)`,
        steps,
        apply() {
          const results = [];
          for (const step of steps) {
            const applied = step.apply();
            if (!applied.skipped && !applied.write && applied.doc) {
              const fp = applied.filePath;
              applied.write = () => writeJsonAtomic(fp, applied.doc);
            }
            results.push(applied);
          }
          const nonSkipped = results.filter((r) => !r.skipped);
          if (removeHooks && nonSkipped.length === 0) {
            return {
              skipped: true,
              reason: 'no legacy Astrolabe hooks found',
              results,
            };
          }
          const primary = nonSkipped[0] || results[0];
          return {
            ...primary,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'grok',
    label: 'Grok Build',
    aliases: ['grokbuild', 'grok-build'],
    context: null,
    guiHost: false,
    detect(home, env = process.env) {
      return grokMod.detectGrok(home, env, { whichFn: which, existsFn: exists });
    },
    plan({
      home,
      launch,
      removeHooks = false,
      projectRoot = null,
      explicitProject = false,
      scope = 'global',
      binPath = null,
      env = process.env,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const dir = grokMod.resolveGrokConfigDir(home, env, explicitConfigDir);
      const hasCustomDir = Boolean(
        explicitConfigDir ||
          readEnvDir(env, ['GROK_CONFIG_DIR', 'GROK_HOME'], home),
      );
      const tomlPath = explicitMcp || grokMod.resolveGrokConfigToml(home, env, explicitConfigDir);
      const baseHooksPaths = resolveHooksPaths(
        hooksConfigPaths,
        grokMod.resolveGrokHooksPath(home, env, explicitConfigDir),
        home,
      );
      const hooksPathsList = [...baseHooksPaths];
      if (
        (scope === 'project' || explicitProject) &&
        projectRoot &&
        !sameComparablePath(projectRoot, home)
      ) {
        hooksPathsList.push(path.join(projectRoot, '.grok', 'hooks', 'astrolabe.json'));
      }
      const hooksPaths = dedupePaths(hooksPathsList);
      if (!removeHooks) {
        assertDistinctMcpAndHooksPaths('grok', tomlPath, hooksPaths);
      }
      const hookBinPath = resolveHookBinPath({ binPath, launch, env });
      const steps = [];
      if (!removeHooks) {
        steps.push({
          kind: 'grok-toml',
          filePath: tomlPath,
          summary: `merge [mcp_servers.astrolabe] into ${tomlPath}`,
          apply() {
            const create = exists(dir) || exists(tomlPath) || hasCustomDir || Boolean(explicitMcp);
            if (!create) {
              return { skipped: true, reason: `missing ${tomlPath} (will not create)` };
            }
            const result = mergeCodexToml(tomlPath, launch);
            return { ...result, write: () => writeTextAtomic(tomlPath, result.text) };
          },
        });
      }
      for (const hooksPath of hooksPaths) {
        steps.push({
          kind: 'grok-hooks-cleanup',
          filePath: hooksPath,
          summary: `strip legacy Astrolabe hooks from ${hooksPath}`,
          apply() {
            const result = grokMod.stripGrokHooksFile(hooksPath, {
              existsFn: exists,
              binPath: hookBinPath,
            });
            if (result.skipped) return result;
            return {
              ...result,
              write: result.deleted
                ? () => fs.rmSync(hooksPath, { force: true })
                : () => writeJsonAtomic(hooksPath, result.doc),
            };
          },
        });
      }
      return {
        kind: removeHooks ? 'grok-hooks-cleanup' : 'grok',
        filePath: removeHooks ? hooksPaths[0] : tomlPath,
        summary: removeHooks
          ? `strip legacy Astrolabe hooks from ${hooksPaths.join(', ')}`
          : `${steps[0].summary} (and strip legacy hooks)`,
        steps,
        apply() {
          const results = [];
          for (const step of steps) {
            const applied = step.apply();
            results.push(applied);
          }
          const nonSkipped = results.filter((r) => !r.skipped);
          if (removeHooks && nonSkipped.length === 0) {
            return {
              skipped: true,
              reason: 'no legacy Astrolabe hooks found',
              results,
            };
          }
          const primary = nonSkipped[0] || results[0];
          return {
            ...primary,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'kimicode',
    label: 'Kimi Code',
    aliases: ['kimi-code', 'kimi_code', 'kimi'],
    context: null,
    guiHost: false,
    detect(home, env = process.env) {
      return kimicodeMod.detectKimiCode(home, env, { whichFn: which, existsFn: exists });
    },
    plan({
      home,
      launch,
      removeHooks = false,
      env = process.env,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const dir = kimicodeMod.resolveKimiConfigDir(home, env, explicitConfigDir);
      const hasCustomDir = Boolean(
        explicitConfigDir ||
          readEnvDir(env, ['KIMI_CONFIG_DIR', 'KIMI_HOME'], home),
      );
      const mcpPath = explicitMcp || kimicodeMod.resolveKimiMcpPath(home, env, explicitConfigDir);
      const tomlPaths = resolveHooksPaths(
        hooksConfigPaths,
        kimicodeMod.resolveKimiConfigToml(home, env, explicitConfigDir),
        home,
      );
      if (!removeHooks) {
        assertDistinctMcpAndHooksPaths('kimicode', mcpPath, tomlPaths);
      }
      const entry = jsonServerEntry(launch);
      const steps = [];
      if (!removeHooks) {
        steps.push({
          kind: 'json-mcp',
          filePath: mcpPath,
          summary: `merge mcpServers.astrolabe into ${mcpPath}`,
          apply() {
            const create = exists(dir) || exists(mcpPath) || hasCustomDir || Boolean(explicitMcp);
            const result = mergeJsonMcpFile(mcpPath, entry, { create });
            if (result.skipped) return result;
            return { ...result, write: () => writeJsonAtomic(mcpPath, result.doc) };
          },
        });
      }
      for (const tomlPath of tomlPaths) {
        steps.push({
          kind: 'kimi-hooks-cleanup',
          filePath: tomlPath,
          summary: `strip legacy Astrolabe hooks from ${tomlPath}`,
          apply() {
            const result = kimicodeMod.stripKimiHooksToml(tomlPath, { existsFn: exists });
            if (result.skipped) return result;
            return { ...result, write: () => writeTextAtomic(tomlPath, result.text) };
          },
        });
      }
      return {
        kind: removeHooks ? 'kimi-hooks-cleanup' : 'kimicode',
        filePath: removeHooks ? tomlPaths[0] : mcpPath,
        summary: removeHooks
          ? `strip legacy Astrolabe hooks from ${tomlPaths.join(', ')}`
          : `${steps[0].summary} (and strip legacy hooks)`,
        steps,
        apply() {
          const results = [];
          for (const step of steps) {
            results.push(step.apply());
          }
          const nonSkipped = results.filter((r) => !r.skipped);
          if (removeHooks && nonSkipped.length === 0) {
            return {
              skipped: true,
              reason: 'no legacy Astrolabe hooks found',
              results,
            };
          }
          const primary = nonSkipped[0] || results[0];
          return {
            ...primary,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'zcode',
    label: 'ZCode',
    aliases: ['z-code', 'zai'],
    context: null,
    guiHost: true,
    detect(home, env = process.env) {
      return zcodeMod.detectZCode(home, env, { whichFn: which, existsFn: exists });
    },
    plan({
      home,
      launch,
      removeHooks = false,
      binPath = null,
      env = process.env,
      pyrightPath = undefined,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      const explicitConfigDir = expandHome(configDir, home);
      const explicitMcp = expandHome(mcpConfigPath, home);
      const explicitHooks = normalizeExplicitHooks(hooksConfigPaths, home);
      const dir = zcodeMod.resolveZcodeConfigDir(home, env, explicitConfigDir);
      const hasCustomDir = Boolean(
        explicitConfigDir ||
          readEnvDir(env, ['ZCODE_CONFIG_DIR', 'ZCODE_HOME'], home),
      );
      const hookBinPath = resolveHookBinPath({ binPath, launch, env });
      const serverEnv = removeHooks
        ? null
        : resolveGuiLspEnv({ env, home, pyrightPath });

      const stepSpecs = [];
      if (removeHooks) {
        const defaultPath = explicitMcp || zcodeMod.resolveZcodeConfigPath(home, exists, env, explicitConfigDir);
        for (const fp of dedupePaths([defaultPath, ...explicitHooks])) {
          stepSpecs.push({
            filePath: fp,
            create: false,
            writeMcp: false,
          });
        }
      } else {
        const primaryMcpPath =
          explicitMcp || zcodeMod.resolveZcodeConfigPath(home, exists, env, explicitConfigDir);
        const hasExplicitOverride = Boolean(hasCustomDir || explicitMcp || explicitHooks.length > 0);
        const primaryCreate =
          exists(dir) ||
          exists(path.join(dir, 'cli')) ||
          exists(primaryMcpPath) ||
          hasExplicitOverride;
        stepSpecs.push({
          filePath: primaryMcpPath,
          create: primaryCreate,
          writeMcp: true,
        });
        for (const fp of explicitHooks) {
          if (sameComparablePath(fp, primaryMcpPath)) continue;
          stepSpecs.push({
            filePath: fp,
            create: false,
            writeMcp: false,
          });
        }
      }

      const primaryPath = stepSpecs[0].filePath;
      const steps = stepSpecs.map((spec) => ({
        kind: 'zcode',
        filePath: spec.filePath,
        apply() {
          const result = zcodeMod.mergeZcodeConfigFile(spec.filePath, launch, {
            create: spec.create,
            writeMcp: spec.writeMcp,
            existsFn: exists,
            binPath: hookBinPath,
            serverEnv: spec.writeMcp ? serverEnv : null,
          });
          if (result.skipped) return result;
          return { ...result, write: () => writeJsonAtomic(spec.filePath, result.doc) };
        },
      }));

      return {
        kind: removeHooks ? 'zcode-hooks-cleanup' : 'zcode',
        filePath: primaryPath,
        summary: removeHooks
          ? `strip legacy Astrolabe hooks from ${stepSpecs.map((s) => s.filePath).join(', ')}`
          : `merge mcp.servers.astrolabe into ${primaryPath} (and strip legacy hooks)`,
        steps,
        apply() {
          if (steps.length === 1) {
            return steps[0].apply();
          }
          const results = steps.map((s) => s.apply());
          const nonSkipped = results.filter((r) => !r.skipped);
          if (removeHooks && nonSkipped.length === 0) {
            return {
              skipped: true,
              reason: 'no legacy Astrolabe hooks found',
              results,
            };
          }
          const primary = nonSkipped[0] || results[0];
          return {
            ...primary,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },
  {
    id: 'antigravity',
    label: 'Google Antigravity (CLI & App)',
    aliases: ['agy', 'antigravity-cli', 'antigravity-app', 'antigravity-ide'],
    context: null,
    guiHost: true,
    detect(home, env = process.env) {
      return antigravityMod.detectAntigravity(home, env, {
        whichFn: which,
        existsFn: exists,
      });
    },
    plan({
      home,
      launch,
      alwaysLoad = true,
      projectRoot = null,
      scope = 'global',
      removeHooks = false,
      env = process.env,
      pyrightPath = undefined,
      configDir = null,
      mcpConfigPath = null,
      hooksConfigPaths = null,
    }) {
      assertNoHooksConfigOverride('antigravity', hooksConfigPaths);
      const projectScope = scope === 'project';
      const explicitMcp = expandHome(mcpConfigPath, home);
      const resolvedProjectRoot = projectScope
        ? cursorMod.canonicalizePath(projectRoot || cursorMod.resolveProjectRoot(process.cwd()))
        : null;
      const filePath =
        explicitMcp ||
        (projectScope
          ? antigravityMod.resolveAntigravityProjectMcpPath(resolvedProjectRoot)
          : antigravityMod.resolveAntigravityMcpPath(home, env, configDir));

      if (removeHooks) {
        return {
          kind: 'json-mcp',
          filePath,
          summary: 'MCP-only client (no legacy hooks)',
          apply() {
            return { skipped: true, reason: 'MCP-only client (no legacy hooks)' };
          },
        };
      }

      const entry = antigravityMod.antigravityServerEntry(launch, {
        alwaysLoad,
        cwd: projectScope ? resolvedProjectRoot : null,
        toolNames: CATALOG_TOOL_NAMES,
        env: resolveGuiLspEnv({ env, home, pyrightPath }),
      });
      const warnings = [];
      const legacyPath = antigravityMod.hasLegacyAntigravityEntry(home, { existsFn: exists });
      if (legacyPath && !sameComparablePath(legacyPath, filePath)) {
        warnings.push(
          `legacy Antigravity entry found in ${legacyPath}; Antigravity CLI/App/IDE now share ${filePath}`,
        );
      }

      const steps = [
        {
          kind: 'json-mcp',
          filePath,
          apply() {
            const result = mergeJsonMcpFile(filePath, entry, { create: true });
            return {
              ...result,
              ...(warnings.length ? { warnings } : {}),
              write: () => writeJsonAtomic(filePath, result.doc),
            };
          },
        },
      ];

      let rulesPath = null;
      if (projectScope) {
        rulesPath = antigravityMod.resolveAntigravityProjectRulesPath(resolvedProjectRoot);
        steps.push({
          kind: 'antigravity-rules',
          filePath: rulesPath,
          apply() {
            const text = antigravityMod.renderAntigravityRules(resolvedProjectRoot, { home });
            const result = antigravityMod.mergeRulesFile(rulesPath, text, { existsFn: exists });
            return {
              ...result,
              write: () => writeTextAtomic(rulesPath, result.text),
            };
          },
        });
      }

      return {
        kind: projectScope ? 'antigravity-project' : 'json-mcp',
        filePath,
        entry,
        summary: projectScope
          ? `merge mcpServers.astrolabe into ${filePath} + write ${rulesPath}`
          : `merge mcpServers.astrolabe into ${filePath}`,
        steps,
        apply() {
          if (steps.length === 1) {
            return steps[0].apply();
          }
          const results = steps.map((s) => s.apply());
          const primary = results[0];
          return {
            ...primary,
            results,
            write: () => {
              for (const r of results) {
                if (!r.skipped && r.write) r.write();
              }
            },
          };
        },
      };
    },
  },

];

function getClient(id) {
  return (
    CLIENTS.find(
      (c) => c && (c.id === id || (Array.isArray(c.aliases) && c.aliases.includes(id))),
    ) || null
  );
}

function canonicalClientId(id) {
  const c = getClient(id);
  return c ? c.id : id;
}

module.exports = {
  CLIENTS,
  CATALOG_TOOL_NAMES,
  LEGACY_TOOL_ALIASES,
  PACKAGE_NAME,
  SERVER_NAME,
  migrateIdeAllowlist,
  checkCursorAllowlist,
  which,
  exists,
  resolveLaunch,
  jsonServerEntry,
  mergeServerEntry,
  findTomlSection,
  mergeTomlSection,
  mergeJsonMcpFile,
  mergeCodexToml,
  mergeCursorPermissions,
  DEFAULT_LSP_TIMEOUT: lspEnvMod.DEFAULT_LSP_TIMEOUT,
  pyrightCandidateDirs: lspEnvMod.pyrightCandidateDirs,
  commonDevPathDirs: lspEnvMod.commonDevPathDirs,
  buildGuiLspEnv: lspEnvMod.buildGuiLspEnv,
  backupFile,
  writeJsonAtomic,
  writeTextAtomic,
  getClient,
  canonicalClientId,
  appSupport,
  clineSettingsPath,
  rooSettingsPath,
  normalizeComparablePath,
  sameComparablePath,
  // OpenCode / DSH helpers (tests)
  mergeOpenCodeMcpFile: opencodeMod.mergeOpenCodeMcpFile,
  detectOpenCodeMcpFormat: opencodeMod.detectOpenCodeMcpFormat,
  resolveOpenCodeConfigDir: opencodeMod.resolveOpenCodeConfigDir,
  resolveOpenCodePluginPath: opencodeMod.resolveOpenCodePluginPath,
  resolveOpenCodeConfigPath: opencodeMod.resolveOpenCodeConfigPath,
  stripOpenCodeGuardPluginFile: opencodeMod.stripOpenCodeGuardPluginFile,
  stripOpenCodeGuardPlugin: opencodeMod.stripOpenCodeGuardPlugin,
  resolveDshHome: dshMod.resolveDshHome,
  resolveDshPatchPath: dshMod.resolveDshPatchPath,
  findExistingDshPluginInstallDirs: dshMod.findExistingDshPluginInstallDirs,
  detectDsh: dshMod.detectDsh,
  stripDshCordisPatch: dshMod.stripDshCordisPatch,
  parseJsonc: require('./jsonc').parseJsonc,
  // Claude Code / Codebuddy / Grok / Kimi / ZCode / Cursor helpers (tests)
  resolveClaudeConfigDir: claudeCodeMod.resolveClaudeConfigDir,
  resolveClaudeMcpPath: claudeCodeMod.resolveClaudeMcpPath,
  resolveClaudeSettingsPath: claudeCodeMod.resolveClaudeSettingsPath,
  discoverClaudeSettingsPaths: claudeCodeMod.discoverClaudeSettingsPaths,
  mergeClaudeCodeHooksSettings: claudeCodeMod.mergeClaudeCodeHooksSettings,
  stripClaudeCodeHooksSettings: claudeCodeMod.stripClaudeCodeHooksSettings,
  inspectClaudeProjectHooks: claudeCodeMod.inspectClaudeProjectHooks,
  CLAUDE_CODE_REMIND_MATCHER: claudeCodeMod.REMIND_MATCHER,
  resolveCodebuddyConfigDir: codebuddyMod.resolveCodebuddyConfigDir,
  resolveCodebuddyMcpPath: codebuddyMod.resolveCodebuddyMcpPath,
  resolveCodebuddySettingsPath: codebuddyMod.resolveCodebuddySettingsPath,
  stripCodebuddyHooksSettings: codebuddyMod.stripCodebuddyHooksSettings,
  resolveGrokConfigDir: grokMod.resolveGrokConfigDir,
  resolveGrokConfigToml: grokMod.resolveGrokConfigToml,
  resolveGrokHooksPath: grokMod.resolveGrokHooksPath,
  stripGrokHooksFile: grokMod.stripGrokHooksFile,
  resolveKimiConfigDir: kimicodeMod.resolveKimiConfigDir,
  resolveKimiMcpPath: kimicodeMod.resolveKimiMcpPath,
  resolveKimiConfigToml: kimicodeMod.resolveKimiConfigToml,
  stripKimiHooksToml: kimicodeMod.stripKimiHooksToml,
  resolveZcodeConfigDir: zcodeMod.resolveZcodeConfigDir,
  resolveZcodeConfigPath: zcodeMod.resolveZcodeConfigPath,
  mergeZcodeConfigFile: zcodeMod.mergeZcodeConfigFile,
  resolveCursorConfigDir: cursorMod.resolveCursorConfigDir,
  resolveCursorHooksPath: cursorMod.resolveCursorHooksPath,
  mergeCursorHooksFile: cursorMod.mergeCursorHooksFile,
  stripCursorHooksFile: cursorMod.stripCursorHooksFile,
  CURSOR_REMIND_MATCHER: cursorMod.REMIND_MATCHER,
  resolveCursorProjectRoot: cursorMod.resolveProjectRoot,
  canonicalizePath: cursorMod.canonicalizePath,
  cursorProjectSlug: cursorMod.projectSlug,
  resolveCursorApprovalPath: cursorMod.resolveApprovalPath,
  resolveCursorDisabledPath: cursorMod.resolveDisabledPath,
  detectPyright: cursorMod.detectPyright,
  cursorServerEntry: cursorMod.cursorServerEntry,
  buildCursorEnv: cursorMod.buildCursorEnv,
  renderCursorRules: cursorMod.renderCursorRules,
  loadCursorL1Template: cursorMod.loadL1Template,
  mergeCursorRulesFile: cursorMod.mergeRulesFile,
  checkCursorApprovalFile: cursorMod.checkApprovalFile,
  removeAstrolabeFromCursorDisabled: cursorMod.removeAstrolabeFromDisabled,
  enableCursorApproval: cursorMod.enableCursorApproval,
  // Antigravity helpers (tests)
  resolveAntigravityConfigDir: antigravityMod.resolveAntigravityConfigDir,
  resolveAntigravityMcpPath: antigravityMod.resolveAntigravityMcpPath,
  resolveLegacyAntigravityMcpPath: antigravityMod.resolveLegacyAntigravityMcpPath,
  resolveAntigravityProjectMcpPath: antigravityMod.resolveAntigravityProjectMcpPath,
  resolveAntigravityProjectRulesPath: antigravityMod.resolveAntigravityProjectRulesPath,
  detectAntigravity: antigravityMod.detectAntigravity,
  antigravityServerEntry: antigravityMod.antigravityServerEntry,
  hasLegacyAntigravityEntry: antigravityMod.hasLegacyAntigravityEntry,
  renderAntigravityRules: antigravityMod.renderAntigravityRules,
};
