'use strict';

const fs = require('fs');
const path = require('path');
const cursorMod = require('./cursor');
const {
  expandHome,
  readEnvDir,
  canonicalizePath,
  loadL1Template,
  discoverChildGitRepos,
  mergeRulesFile,
} = cursorMod;

const SERVER_NAME = 'astrolabe';
const DEFAULT_TIMEOUT_SECONDS = 300;
const L1_PLACEHOLDER = '{{INDEX_ROOT}}';
const CURSOR_TOOLS_LINE =
  'Cursor exposes these MCP tools as `astrolabe-resolve_contx`, `astrolabe-search_code`, `astrolabe-find_symbol`, `astrolabe-find_refs`, `astrolabe-goto_def`, `astrolabe-get_diag`, and `astrolabe-get_lang`.';
const ANTIGRAVITY_TOOLS_LINE =
  'Antigravity exposes these MCP tools from the `astrolabe` server as `resolve_contx`, `search_code`, `find_symbol`, `find_refs`, `goto_def`, `get_diag`, and `get_lang`.';

function resolveAntigravityConfigDir(home, env = process.env, configDir = null) {
  const explicit = expandHome(configDir, home);
  if (explicit) return explicit;
  return (
    readEnvDir(env, ['ANTIGRAVITY_CONFIG_DIR'], home) ||
    path.join(home, '.gemini', 'config')
  );
}

function resolveAntigravityMcpPath(home, env = process.env, configDir = null) {
  return path.join(resolveAntigravityConfigDir(home, env, configDir), 'mcp_config.json');
}

function resolveLegacyAntigravityMcpPath(home) {
  return path.join(home, '.gemini', 'antigravity', 'mcp_config.json');
}

function resolveAntigravityProjectMcpPath(projectRoot) {
  return path.join(canonicalizePath(projectRoot), '.agents', 'mcp_config.json');
}

function resolveAntigravityProjectRulesPath(projectRoot) {
  return path.join(canonicalizePath(projectRoot), '.agents', 'rules', 'astrolabe.md');
}

function detectAntigravity(
  home,
  env = process.env,
  { whichFn, existsFn = fs.existsSync, platform = process.platform } = {},
) {
  const evidence = [];
  const customDir = readEnvDir(env, ['ANTIGRAVITY_CONFIG_DIR'], home);
  const mcpPath = resolveAntigravityMcpPath(home, env);
  const cliDir = path.join(home, '.gemini', 'antigravity-cli');
  const legacyDir = path.join(home, '.gemini', 'antigravity');

  if (typeof whichFn === 'function' && whichFn('agy', env)) {
    evidence.push('agy on PATH');
  }
  if (existsFn(mcpPath)) {
    evidence.push(customDir ? mcpPath : '~/.gemini/config/mcp_config.json');
  }
  if (existsFn(cliDir)) {
    evidence.push('~/.gemini/antigravity-cli/');
  }
  if (existsFn(legacyDir)) {
    evidence.push('~/.gemini/antigravity/');
  }
  if (platform === 'darwin') {
    if (existsFn('/Applications/Antigravity.app')) {
      evidence.push('/Applications/Antigravity.app');
    } else if (existsFn(path.join(home, 'Applications', 'Antigravity.app'))) {
      evidence.push('~/Applications/Antigravity.app');
    }
  }
  return { detected: evidence.length > 0, evidence };
}

function antigravityServerEntry(
  launch,
  {
    alwaysLoad = true,
    timeoutSeconds = DEFAULT_TIMEOUT_SECONDS,
    cwd = null,
    toolNames = [],
    env = null,
  } = {},
) {
  const entry = {
    command: launch.command,
    args: Array.isArray(launch.args) ? [...launch.args] : [],
    timeoutSeconds,
  };
  if (cwd) {
    entry.cwd = cwd;
  }
  if (env && typeof env === 'object' && !Array.isArray(env) && Object.keys(env).length > 0) {
    entry.env = { ...env };
  }
  if (alwaysLoad !== false && Array.isArray(toolNames) && toolNames.length > 0) {
    const tools = {};
    for (const name of toolNames) {
      tools[name] = { eager: true };
    }
    entry.tools = tools;
  }
  return entry;
}

function hasLegacyAntigravityEntry(home, { existsFn = fs.existsSync } = {}) {
  const legacyPath = resolveLegacyAntigravityMcpPath(home);
  if (!existsFn(legacyPath)) return null;
  try {
    const raw = fs.readFileSync(legacyPath, 'utf8').replace(/^\uFEFF/, '');
    if (raw.trim() === '') return null;
    const doc = JSON.parse(raw);
    if (
      doc &&
      typeof doc === 'object' &&
      doc.mcpServers &&
      typeof doc.mcpServers === 'object' &&
      Object.prototype.hasOwnProperty.call(doc.mcpServers, SERVER_NAME)
    ) {
      return legacyPath;
    }
  } catch {
    // ignore malformed legacy file
  }
  return null;
}

function renderAntigravityRules(arg1, options = {}) {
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

  const root = canonicalizePath(projectRoot);
  const cursorRendered = cursorMod.renderCursorRules({
    template: template !== undefined ? template : loadL1Template(),
    projectRoot: root,
    children:
      children !== undefined
        ? children
        : projectRoot
          ? discoverChildGitRepos(root, home !== undefined ? { home } : undefined)
          : [],
    home,
  });

  // Strip Cursor's YAML frontmatter and adapt the tool-name line for Antigravity.
  const withoutFrontmatter = cursorRendered.replace(/^---[\s\S]*?---\s*/, '');
  const body = withoutFrontmatter
    .replace(CURSOR_TOOLS_LINE, ANTIGRAVITY_TOOLS_LINE)
    .split(L1_PLACEHOLDER)
    .join(root)
    .trim();

  const frontmatter = [
    '---',
    'trigger: always_on',
    'description: Astrolabe MCP code intelligence for Antigravity. Prefer astrolabe tools over grep/read for code discovery, references, and navigation.',
    '---',
    '',
    '',
  ].join('\n');

  return `${frontmatter}${body}\n`;
}

module.exports = {
  DEFAULT_TIMEOUT_SECONDS,
  resolveAntigravityConfigDir,
  resolveAntigravityMcpPath,
  resolveLegacyAntigravityMcpPath,
  resolveAntigravityProjectMcpPath,
  resolveAntigravityProjectRulesPath,
  detectAntigravity,
  antigravityServerEntry,
  hasLegacyAntigravityEntry,
  renderAntigravityRules,
  mergeRulesFile,
};
