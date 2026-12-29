'use strict';

const DEFAULT_PRESERVE_TIMEOUT_KEYS = ['timeoutSeconds', 'timeout'];
const DEFAULT_MANAGED_KEYS = [
  'command',
  'args',
  'type',
  'enabled',
  'alwaysLoad',
  'tools',
  'disabled',
];
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeKey(key) {
  return typeof key === 'string' && !UNSAFE_KEYS.has(key);
}

function isPathEnvKey(key) {
  return typeof key === 'string' && key.toLowerCase() === 'path';
}

function clonePlainObjectSafe(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!isSafeKey(k)) continue;
    out[k] = v;
  }
  return out;
}

function cloneEntry(entry) {
  if (!isPlainObject(entry)) return {};
  const out = {};
  for (const [k, v] of Object.entries(entry)) {
    if (!isSafeKey(k)) continue;
    if (k === 'command' && Array.isArray(v)) {
      out.command = [...v];
    } else if (k === 'args' && Array.isArray(v)) {
      out.args = [...v];
    } else if (k === 'tools' && isPlainObject(v)) {
      const tools = {};
      for (const [tk, tv] of Object.entries(v)) {
        if (!isSafeKey(tk)) continue;
        tools[tk] = isPlainObject(tv) ? clonePlainObjectSafe(tv) : tv;
      }
      out.tools = tools;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Merge `nextEnv` and `existingEnv` into a safe plain object:
 * - Rejects `__proto__`, `constructor`, and `prototype`.
 * - Existing user env keys always win over `nextEnv`.
 * - Collapses case-variant `PATH`/`Path` collisions into a single key so
 *   Windows configs never emit both `PATH` and `Path`.
 * - Never lets an empty `existingEnv.PATH === ""` (or empty `Path`) overwrite
 *   a non-empty `nextEnv.PATH`.
 */
function mergeEnvMaps(nextEnv, existingEnv) {
  const merged = {};
  const nextPathEntries = [];
  const existingPathEntries = [];

  if (isPlainObject(nextEnv)) {
    for (const [k, v] of Object.entries(nextEnv)) {
      if (!isSafeKey(k) || v === undefined) continue;
      if (isPathEnvKey(k)) {
        nextPathEntries.push([k, v]);
      } else {
        merged[k] = v;
      }
    }
  }

  if (isPlainObject(existingEnv)) {
    for (const [k, v] of Object.entries(existingEnv)) {
      if (!isSafeKey(k) || v === undefined) continue;
      if (isPathEnvKey(k)) {
        existingPathEntries.push([k, v]);
      } else {
        merged[k] = v;
      }
    }
  }

  const pickNonEmpty = (entries) => {
    const exact = entries.find(([k, v]) => k === 'PATH' && typeof v === 'string' && v.length > 0);
    if (exact) return exact;
    return entries.find(([, v]) => typeof v === 'string' && v.length > 0) || null;
  };

  const existingNonEmpty = pickNonEmpty(existingPathEntries);
  const nextNonEmpty = pickNonEmpty(nextPathEntries);
  const allPathKeys = new Set([
    ...nextPathEntries.map(([k]) => k),
    ...existingPathEntries.map(([k]) => k),
  ]);

  if (existingNonEmpty) {
    const targetKey = allPathKeys.size > 1 ? 'PATH' : existingNonEmpty[0];
    merged[targetKey] = existingNonEmpty[1];
  } else if (nextNonEmpty) {
    const targetKey = allPathKeys.size > 1 ? 'PATH' : nextNonEmpty[0];
    merged[targetKey] = nextNonEmpty[1];
  } else if (existingPathEntries.length > 0) {
    const [k, v] = existingPathEntries[existingPathEntries.length - 1];
    const targetKey = allPathKeys.size > 1 ? 'PATH' : k;
    merged[targetKey] = v;
  } else if (nextPathEntries.length > 0) {
    const [k, v] = nextPathEntries[nextPathEntries.length - 1];
    const targetKey = allPathKeys.size > 1 ? 'PATH' : k;
    merged[targetKey] = v;
  }

  return merged;
}

/**
 * Losslessly merge an Astrolabe-managed server entry onto an existing user
 * entry so re-running `astrolabe setup` never wipes user customizations.
 *
 * - Merges `[envKey]` so existing user env keys always win and are never
 *   deleted, collapses `PATH`/`Path` case collisions, and refuses to let an
 *   empty existing `PATH` overwrite a non-empty managed `PATH`. Only attaches
 *   `[envKey]` when non-empty.
 * - Preserves boolean `existingEntry.disabled` and `existingEntry.enabled` when the
 *   corresponding field on `nextEntry` is undefined.
 * - Preserves `preserveTimeoutKeys`: when `nextEntry[k]` is undefined, preserves
 *   `existingEntry[k]` verbatim (even `0` or `"60s"`); when `nextEntry[k]` is
 *   defined, preserves `existingEntry[k]` if it is a finite positive number
 *   larger than `nextEntry[k]`.
 * - Preserves user-pinned `cwd` (when `nextEntry.cwd` is absent) and all other
 *   unknown user-added top-level keys outside the Astrolabe-managed set
 *   (`command`, `args`, `type`, `enabled`, `alwaysLoad`, `tools`, `disabled`,
 *   `envKey`, `...preserveTimeoutKeys`), while skipping unsafe prototype keys.
 */
function mergeServerEntry(
  existingEntry,
  nextEntry,
  { envKey = 'env', preserveTimeoutKeys = DEFAULT_PRESERVE_TIMEOUT_KEYS } = {},
) {
  const next = isPlainObject(nextEntry) ? nextEntry : {};
  const out = cloneEntry(next);
  const hasExisting = isPlainObject(existingEntry);

  if (isSafeKey(envKey)) {
    const mergedEnv = mergeEnvMaps(next[envKey], hasExisting ? existingEntry[envKey] : null);
    if (Object.keys(mergedEnv).length > 0) {
      out[envKey] = mergedEnv;
    } else {
      delete out[envKey];
    }
  }

  if (!hasExisting) {
    return out;
  }

  if (typeof existingEntry.disabled === 'boolean' && next.disabled === undefined) {
    out.disabled = existingEntry.disabled;
  }
  if (typeof existingEntry.enabled === 'boolean' && next.enabled === undefined) {
    out.enabled = existingEntry.enabled;
  }

  const timeoutKeys = Array.isArray(preserveTimeoutKeys) ? preserveTimeoutKeys : [];
  for (const key of timeoutKeys) {
    if (!isSafeKey(key) || !Object.prototype.hasOwnProperty.call(existingEntry, key)) continue;
    const existingVal = existingEntry[key];
    if (existingVal === undefined) continue;
    const nextVal = next[key];
    if (nextVal === undefined) {
      out[key] = existingVal;
    } else if (
      typeof existingVal === 'number' &&
      Number.isFinite(existingVal) &&
      existingVal > 0 &&
      (typeof nextVal !== 'number' || !Number.isFinite(nextVal) || existingVal > nextVal)
    ) {
      out[key] = existingVal;
    }
  }

  const managed = new Set([...DEFAULT_MANAGED_KEYS, envKey, ...timeoutKeys]);
  for (const [key, value] of Object.entries(existingEntry)) {
    if (!isSafeKey(key) || managed.has(key) || value === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = value;
    }
  }

  return out;
}

/**
 * Scan one line of TOML value text and advance multi-line delimiter state.
 * Resets single-line string states at end of line; preserves multi-line
 * triple-quoted string states and bracket/brace nesting depth across lines.
 */
function scanTomlValueLine(text, state) {
  let i = 0;
  const len = text.length;
  let inBasic = false;
  let inLiteral = false;

  while (i < len) {
    const ch = text[i];

    if (state.inBasicMulti) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
        if (text[i + 3] === '"' && text[i + 4] === '"') {
          i += 5;
        } else if (text[i + 3] === '"') {
          i += 4;
        } else {
          i += 3;
        }
        state.inBasicMulti = false;
        continue;
      }
      i += 1;
      continue;
    }

    if (state.inLiteralMulti) {
      if (ch === "'" && text[i + 1] === "'" && text[i + 2] === "'") {
        if (text[i + 3] === "'" && text[i + 4] === "'") {
          i += 5;
        } else if (text[i + 3] === "'") {
          i += 4;
        } else {
          i += 3;
        }
        state.inLiteralMulti = false;
        continue;
      }
      i += 1;
      continue;
    }

    if (inBasic) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') inBasic = false;
      i += 1;
      continue;
    }

    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      i += 1;
      continue;
    }

    if (ch === '#') {
      break;
    }
    if (ch === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
      state.inBasicMulti = true;
      i += 3;
      continue;
    }
    if (ch === "'" && text[i + 1] === "'" && text[i + 2] === "'") {
      state.inLiteralMulti = true;
      i += 3;
      continue;
    }
    if (ch === '"') {
      inBasic = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inLiteral = true;
      i += 1;
      continue;
    }
    if (ch === '[') {
      state.bracketDepth += 1;
    } else if (ch === ']') {
      if (state.bracketDepth > 0) state.bracketDepth -= 1;
    } else if (ch === '{') {
      state.braceDepth += 1;
    } else if (ch === '}') {
      if (state.braceDepth > 0) state.braceDepth -= 1;
    }
    i += 1;
  }
}

function isContinuationOpen(state) {
  return (
    state.inBasicMulti ||
    state.inLiteralMulti ||
    state.bracketDepth > 0 ||
    state.braceDepth > 0
  );
}

/**
 * Parse the key portion of a TOML assignment line (`key = value`).
 * Returns `{ key, valueStart }` or `null` if the line is not an assignment.
 */
function parseTomlAssignment(line) {
  const len = line.length;
  let i = 0;
  while (i < len && (line[i] === ' ' || line[i] === '\t')) i += 1;
  if (i >= len || line[i] === '#' || line[i] === '[') return null;

  const segments = [];
  for (;;) {
    while (i < len && (line[i] === ' ' || line[i] === '\t')) i += 1;
    if (i >= len) return null;
    const ch = line[i];
    if (ch === '"') {
      let seg = '';
      i += 1;
      let closed = false;
      while (i < len) {
        if (line[i] === '\\' && i + 1 < len) {
          seg += line[i + 1];
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          i += 1;
          closed = true;
          break;
        }
        seg += line[i];
        i += 1;
      }
      if (!closed) return null;
      segments.push(seg);
    } else if (ch === "'") {
      let seg = '';
      i += 1;
      let closed = false;
      while (i < len) {
        if (line[i] === "'") {
          i += 1;
          closed = true;
          break;
        }
        seg += line[i];
        i += 1;
      }
      if (!closed) return null;
      segments.push(seg);
    } else {
      const start = i;
      while (i < len && /[A-Za-z0-9_-]/.test(line[i])) i += 1;
      if (i === start) return null;
      segments.push(line.slice(start, i));
    }

    while (i < len && (line[i] === ' ' || line[i] === '\t')) i += 1;
    if (i < len && line[i] === '.') {
      i += 1;
      continue;
    }
    if (i < len && line[i] === '=') {
      return {
        key: segments.join('.'),
        valueStart: i + 1,
      };
    }
    return null;
  }
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Find the byte/char offset within `afterHeaderText` where the next TOML table
 * header (`[...]` / `[[...]]`) begins, ignoring `[` inside multi-line strings,
 * arrays, or inline tables. Returns `afterHeaderText.length` when the section
 * runs to EOF.
 */
function findTomlSectionEnd(afterHeaderText) {
  if (!afterHeaderText) return 0;
  const state = {
    inBasicMulti: false,
    inLiteralMulti: false,
    bracketDepth: 0,
    braceDepth: 0,
  };
  let offset = 0;
  const len = afterHeaderText.length;

  while (offset < len) {
    const nl = afterHeaderText.indexOf('\n', offset);
    const lineEnd = nl === -1 ? len : nl;
    const line = afterHeaderText.slice(offset, lineEnd).replace(/\r$/, '');

    if (!isContinuationOpen(state)) {
      if (/^[ \t]*\[/.test(line)) {
        return offset;
      }
      const parsed = parseTomlAssignment(line);
      if (parsed) {
        scanTomlValueLine(line.slice(parsed.valueStart), state);
      }
    } else {
      scanTomlValueLine(line, state);
    }

    offset = nl === -1 ? len : nl + 1;
  }

  return len;
}

/**
 * Locate a TOML table section `[<tableName>]` while tracking multiline
 * `"""..."""` and `'''...'''` strings, arrays, and inline tables so a literal
 * `[<tableName>]` inside an earlier multiline value never false-matches.
 * Supports leading UTF-8 BOM, optional leading indentation, and optional
 * trailing `# comment` on the header line.
 *
 * Returns `{ headerStart, headerEnd, headerLine, bodyStart, sectionEnd }` or `null`.
 */
function findTomlSection(text, tableName) {
  if (typeof text !== 'string' || !text || typeof tableName !== 'string' || !tableName) {
    return null;
  }
  const headerRe = new RegExp(
    `^[ \\t]*\\[[ \\t]*${escapeRegExp(tableName)}[ \\t]*\\][ \\t]*(?:#.*)?$`,
  );
  const state = {
    inBasicMulti: false,
    inLiteralMulti: false,
    bracketDepth: 0,
    braceDepth: 0,
  };
  let offset = 0;
  const len = text.length;

  while (offset < len) {
    const nl = text.indexOf('\n', offset);
    const lineEnd = nl === -1 ? len : nl;
    const rawLine = text.slice(offset, lineEnd);
    const line = (offset === 0 ? rawLine.replace(/^\uFEFF/, '') : rawLine).replace(/\r$/, '');

    if (!isContinuationOpen(state)) {
      if (headerRe.test(line)) {
        const after = text.slice(lineEnd);
        const bodyRelEnd = findTomlSectionEnd(after);
        return {
          headerStart: offset,
          headerEnd: lineEnd,
          headerLine: line.trimEnd(),
          bodyStart: lineEnd,
          sectionEnd: lineEnd + bodyRelEnd,
        };
      }
      const parsed = parseTomlAssignment(line);
      if (parsed) {
        scanTomlValueLine(line.slice(parsed.valueStart), state);
      }
    } else {
      scanTomlValueLine(line, state);
    }

    offset = nl === -1 ? len : nl + 1;
  }

  return null;
}

/**
 * Merge managed TOML key assignment lines (e.g. `command = ...`, `args = [...]`)
 * into an existing TOML section body (the text below `[mcp_servers.astrolabe]`
 * and before the next `[...]` table header).
 *
 * Replaces managed keys in-place (including multi-line array values) while
 * preserving comments, blank lines inside the section, and all unmanaged keys
 * (e.g. inline `env = { ... }`, `startup_timeout_sec`, `tool_timeout_sec`).
 */
function mergeTomlSection(existingSectionBody, managedLines) {
  const managedList = [];
  const managedMap = new Map();
  for (const rawLine of Array.isArray(managedLines) ? managedLines : []) {
    if (typeof rawLine !== 'string') continue;
    const clean = rawLine.replace(/\r?\n$/, '');
    const parsed = parseTomlAssignment(clean);
    if (!parsed) continue;
    if (!managedMap.has(parsed.key)) {
      managedList.push({ key: parsed.key });
    }
    managedMap.set(parsed.key, clean);
  }

  const normalizedBody = String(existingSectionBody || '').replace(/\r\n?/g, '\n');
  const rawLines = normalizedBody.split('\n');
  // Trim leading and trailing blank lines so repeated runs stay idempotent.
  let startIdx = 0;
  while (startIdx < rawLines.length && rawLines[startIdx].trim() === '') startIdx += 1;
  let endIdx = rawLines.length;
  while (endIdx > startIdx && rawLines[endIdx - 1].trim() === '') endIdx -= 1;
  const lines = rawLines.slice(startIdx, endIdx);

  if (lines.length === 0) {
    return managedList.map((m) => managedMap.get(m.key)).join('\n');
  }

  // Group physical lines into logical items (comment, blank, or assignment).
  const items = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '') {
      items.push({ kind: 'blank', lines: [line] });
      i += 1;
      continue;
    }
    if (trimmed.startsWith('#')) {
      items.push({ kind: 'comment', lines: [line] });
      i += 1;
      continue;
    }
    const parsed = parseTomlAssignment(line);
    if (parsed) {
      const state = {
        inBasicMulti: false,
        inLiteralMulti: false,
        bracketDepth: 0,
        braceDepth: 0,
      };
      const blockLines = [line];
      scanTomlValueLine(line.slice(parsed.valueStart), state);
      i += 1;
      while (i < lines.length && isContinuationOpen(state)) {
        blockLines.push(lines[i]);
        scanTomlValueLine(lines[i], state);
        i += 1;
      }
      items.push({ kind: 'assignment', key: parsed.key, lines: blockLines });
      continue;
    }
    items.push({ kind: 'other', lines: [line] });
    i += 1;
  }

  const emitted = new Set();
  const out = [];
  let lastManagedOutIdx = -1;

  for (const item of items) {
    if (item.kind === 'assignment' && managedMap.has(item.key)) {
      if (!emitted.has(item.key)) {
        out.push(managedMap.get(item.key));
        emitted.add(item.key);
        lastManagedOutIdx = out.length - 1;
      }
      continue;
    }
    for (const l of item.lines) out.push(l);
  }

  const missing = managedList
    .filter((m) => !emitted.has(m.key))
    .map((m) => managedMap.get(m.key));
  if (missing.length > 0) {
    if (lastManagedOutIdx >= 0) {
      out.splice(lastManagedOutIdx + 1, 0, ...missing);
    } else {
      // Insert after any leading comments, before unmanaged keys.
      let insertAt = 0;
      while (insertAt < out.length && out[insertAt].trim().startsWith('#')) {
        insertAt += 1;
      }
      out.splice(insertAt, 0, ...missing);
    }
  }

  // Final boundary trim in case managed removal left leading/trailing blanks.
  while (out.length > 0 && out[0].trim() === '') out.shift();
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();

  return out.join('\n');
}

module.exports = {
  DEFAULT_MANAGED_KEYS,
  DEFAULT_PRESERVE_TIMEOUT_KEYS,
  isPlainObject,
  mergeServerEntry,
  findTomlSection,
  findTomlSectionEnd,
  mergeTomlSection,
};
