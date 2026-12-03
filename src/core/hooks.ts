import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { maskArgs, safeUrl } from './customizations';
import type { ProviderId } from './types';

/**
 * Read-only list of hooks: commands an agent runs on its own when something
 * happens (a tool call, the session starting…). Nothing here runs a hook.
 * Docs checked 2026-12-03:
 *  - Claude Code ✅ code.claude.com/docs/en/hooks: `hooks` in ~/.claude/settings.json,
 *    .claude/settings.json, .claude/settings.local.json, managed settings, a plugin's
 *    hooks/hooks.json (plugin-inventory.ts), and skill/subagent frontmatter (skills only here). Shape
 *    `{ hooks: { Event: [{ matcher, hooks: [{ type, command | url | prompt … }] }] } }`.
 *  - Cursor ✅ cursor.com/docs/agent/hooks (now docs.grok.com/build/agents-window/hooks):
 *    .cursor/hooks.json, ~/.cursor/hooks.json and an enterprise file per OS;
 *    `{ version: 1, hooks: { event: [{ command, matcher?, type? }] } }`.
 *  - Codex ✅ developers.openai.com/codex/hooks (now learn.chatgpt.com/docs/hooks): hooks.json
 *    in $CODEX_HOME, .codex/ (trusted projects) and /etc/codex, or `[hooks]` tables in
 *    config.toml; same matcher-group shape as Claude Code. Non-managed hooks must be
 *    trusted in Codex before they run. (The location list came from a summary of the page: ⚠️.)
 *  - Copilot ✅ code.visualstudio.com/docs/copilot/customization/hooks (Preview) and
 *    docs.github.com/en/copilot/reference/hooks-reference: .github/hooks/*.json,
 *    `hooks` in .github/copilot/settings(.local).json, the project's .claude/settings(.local).json,
 *    ~/.copilot/hooks/*.json and `hooks` in ~/.copilot/settings.json;
 *    `{ version: 1, hooks: { event: [{ type, command | bash | powershell }] } }`.
 * Command text is masked like MCP arguments; env values are never read.
 */
export type HookScope = 'project' | 'local' | 'user' | 'admin' | 'plugin';

export interface HookHandler {
  event: string;
  matcher?: string;
  /** command, http, prompt, agent, mcp_tool… as written (default command). */
  type: string;
  /** What runs, with secret-looking parts masked. */
  command?: string;
  /** For http hooks, without query string or credentials. */
  url?: string;
}

export interface HookFile {
  path: string;
  scope: HookScope;
  agents: ProviderId[];
  hooks: HookHandler[];
  note?: string;
  /** The file exists but couldn't be read as plain JSON. */
  unreadable?: string;
}

export interface HooksInput {
  homeDir: string;
  workspaceFolders: string[];
  platform: NodeJS.Platform;
  codexHome?: string;
  copilotHome?: string;
}

const MAX_HOOKS_FILE_BYTES = 1024 * 1024;
const DEFAULT_HANDLER_TYPE = 'command';
const HOOKS_KEY = 'hooks';

const CLAUDE_MANAGED_SETTINGS: Record<string, string> = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  linux: '/etc/claude-code/managed-settings.json',
  win32: 'C:\\Program Files\\ClaudeCode\\managed-settings.json',
};
const CURSOR_ENTERPRISE_HOOKS: Record<string, string> = {
  darwin: '/Library/Application Support/Cursor/hooks.json',
  linux: '/etc/cursor/hooks.json',
  win32: 'C:\\ProgramData\\Cursor\\hooks.json',
};
const CODEX_SYSTEM_HOOKS: Record<string, string> = {
  darwin: '/etc/codex/hooks.json',
  linux: '/etc/codex/hooks.json',
  win32: 'C:\\ProgramData\\OpenAI\\Codex\\hooks.json',
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** Splits on spaces and masks secret-looking parts (tokens, `--token x`, passwords in URLs). */
export function maskCommand(command: string): string {
  return maskArgs(command.split(/\s+/).filter(Boolean)).join(' ');
}

function handlerFrom(event: string, matcher: string | undefined, raw: Record<string, unknown>): HookHandler {
  const type = text(raw['type']) ?? DEFAULT_HANDLER_TYPE;
  // Copilot accepts bash / powershell instead of command; Claude Code may add args.
  const program = text(raw['command']) ?? text(raw['bash']) ?? text(raw['powershell']);
  const args = Array.isArray(raw['args']) ? raw['args'].map(String) : [];
  const url = text(raw['url']);
  return {
    event,
    matcher: matcher ?? text(raw['matcher']),
    type,
    command: program ? maskCommand([program, ...args].join(' ')) : undefined,
    url: url ? safeUrl(url) : undefined,
  };
}

/**
 * Reads `{ hooks: { Event: [...] } }`. Each entry is either a matcher group with its own
 * `hooks` array (Claude Code, Codex) or a handler itself (Cursor, Copilot).
 */
export function parseHooksObject(root: unknown): HookHandler[] {
  const events = isRecord(root) ? root[HOOKS_KEY] : undefined;
  if (!isRecord(events)) return [];
  const handlers: HookHandler[] = [];
  for (const [event, entries] of Object.entries(events)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries.filter(isRecord)) {
      const isMatcherGroup = Array.isArray(entry[HOOKS_KEY]);
      if (!isMatcherGroup) {
        handlers.push(handlerFrom(event, undefined, entry));
        continue;
      }
      const matcher = text(entry['matcher']);
      for (const inner of (entry[HOOKS_KEY] as unknown[]).filter(isRecord)) handlers.push(handlerFrom(event, matcher, inner));
    }
  }
  return handlers;
}

const TOML_HOOK_GROUP = /^\s*\[\[\s*hooks\.("[^"]+"|[A-Za-z0-9_-]+)\s*\]\]/;
const TOML_HOOK_HANDLER = /^\s*\[\[\s*hooks\.("[^"]+"|[A-Za-z0-9_-]+)\.hooks\s*\]\]/;
const TOML_TABLE = /^\s*\[/;
const TOML_STRING_VALUE = /^\s*([A-Za-z_]+)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/;

function tomlString(quoted: string): string {
  return quoted.startsWith("'") ? quoted.slice(1, -1) : (JSON.parse(quoted) as string);
}

/** Minimal reader for `[[hooks.Event]]` / `[[hooks.Event.hooks]]` tables in Codex's config.toml. */
export function codexTomlHooks(toml: string): HookHandler[] {
  const handlers: HookHandler[] = [];
  let event: string | undefined;
  let matcher: string | undefined;
  let current: Record<string, unknown> | undefined;
  const flush = () => {
    if (event && current) handlers.push(handlerFrom(event, matcher, current));
    current = undefined;
  };
  for (const line of toml.split(/\r?\n/)) {
    const handlerHeader = TOML_HOOK_HANDLER.exec(line);
    const groupHeader = handlerHeader ? null : TOML_HOOK_GROUP.exec(line);
    if (handlerHeader || groupHeader || TOML_TABLE.test(line)) flush();
    if (handlerHeader) {
      const handlerEvent = handlerHeader[1].replace(/"/g, '');
      // A handler table under another event belongs to no matcher group.
      if (handlerEvent !== event) matcher = undefined;
      event = handlerEvent;
      current = {};
      continue;
    }
    if (groupHeader) {
      event = groupHeader[1].replace(/"/g, '');
      matcher = undefined;
      continue;
    }
    if (TOML_TABLE.test(line)) {
      event = undefined;
      continue;
    }
    const keyValue = TOML_STRING_VALUE.exec(line);
    if (!keyValue || !event) continue;
    const value = tomlString(keyValue[2]);
    if (current) current[keyValue[1]] = value;
    else if (keyValue[1] === 'matcher') matcher = value;
  }
  flush();
  return handlers;
}

type Reader = (content: string) => HookHandler[];
const jsonReader: Reader = (content) => parseHooksObject(JSON.parse(content));

async function readHookFile(file: string, read: Reader = jsonReader): Promise<{ hooks: HookHandler[]; unreadable?: string } | undefined> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) return undefined;
  if (stat.size > MAX_HOOKS_FILE_BYTES) return { hooks: [], unreadable: 'Larger than 1 MB: not read.' };
  try {
    return { hooks: read(await fs.readFile(file, 'utf8')) };
  } catch {
    return { hooks: [], unreadable: 'Not plain JSON (comments?): open it to see its hooks.' };
  }
}

async function jsonFilesIn(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json')).map((entry) => path.join(dir, entry.name)).sort();
}

interface Candidate {
  path: string;
  scope: HookScope;
  agents: ProviderId[];
  note?: string;
  read?: Reader;
}

function claudeCandidates(input: HooksInput, workspace: string | undefined): Candidate[] {
  const managed = CLAUDE_MANAGED_SETTINGS[input.platform] ?? CLAUDE_MANAGED_SETTINGS.linux;
  const candidates: Candidate[] = [
    { path: managed, scope: 'admin', agents: ['claude-code'], note: 'Managed settings (organization)' },
    { path: path.join(input.homeDir, '.claude', 'settings.json'), scope: 'user', agents: ['claude-code'] },
  ];
  if (workspace) {
    // Copilot also reads the project's Claude settings files (hooks reference).
    candidates.push(
      { path: path.join(workspace, '.claude', 'settings.json'), scope: 'project', agents: ['claude-code', 'copilot'] },
      { path: path.join(workspace, '.claude', 'settings.local.json'), scope: 'local', agents: ['claude-code', 'copilot'] },
    );
  }
  return candidates;
}

function cursorCandidates(input: HooksInput, workspace: string | undefined): Candidate[] {
  const candidates: Candidate[] = [
    { path: CURSOR_ENTERPRISE_HOOKS[input.platform] ?? CURSOR_ENTERPRISE_HOOKS.linux, scope: 'admin', agents: ['cursor'], note: 'Enterprise' },
    { path: path.join(input.homeDir, '.cursor', 'hooks.json'), scope: 'user', agents: ['cursor'] },
  ];
  if (workspace) candidates.push({ path: path.join(workspace, '.cursor', 'hooks.json'), scope: 'project', agents: ['cursor'] });
  return candidates;
}

function codexCandidates(input: HooksInput, workspace: string | undefined): Candidate[] {
  const codexHome = input.codexHome || path.join(input.homeDir, '.codex');
  const trustNote = 'Codex asks you to trust it before it runs';
  const candidates: Candidate[] = [
    { path: CODEX_SYSTEM_HOOKS[input.platform] ?? CODEX_SYSTEM_HOOKS.linux, scope: 'admin', agents: ['codex'], note: 'Managed' },
    { path: path.join(codexHome, 'hooks.json'), scope: 'user', agents: ['codex'], note: trustNote },
    { path: path.join(codexHome, 'config.toml'), scope: 'user', agents: ['codex'], note: `[hooks] in config.toml · ${trustNote}`, read: codexTomlHooks },
  ];
  if (workspace) {
    candidates.push(
      { path: path.join(workspace, '.codex', 'hooks.json'), scope: 'project', agents: ['codex'], note: `Trusted projects only · ${trustNote}` },
      { path: path.join(workspace, '.codex', 'config.toml'), scope: 'project', agents: ['codex'], note: `[hooks] in config.toml · ${trustNote}`, read: codexTomlHooks },
    );
  }
  return candidates;
}

async function copilotCandidates(input: HooksInput, workspace: string | undefined): Promise<Candidate[]> {
  const copilotHome = input.copilotHome || path.join(input.homeDir, '.copilot');
  const candidates: Candidate[] = [];
  if (workspace) {
    for (const file of await jsonFilesIn(path.join(workspace, '.github', 'hooks'))) candidates.push({ path: file, scope: 'project', agents: ['copilot'] });
    candidates.push(
      { path: path.join(workspace, '.github', 'copilot', 'settings.json'), scope: 'project', agents: ['copilot'] },
      { path: path.join(workspace, '.github', 'copilot', 'settings.local.json'), scope: 'local', agents: ['copilot'] },
    );
  }
  for (const file of await jsonFilesIn(path.join(copilotHome, 'hooks'))) candidates.push({ path: file, scope: 'user', agents: ['copilot'] });
  candidates.push({ path: path.join(copilotHome, 'settings.json'), scope: 'user', agents: ['copilot'], note: 'Copilot CLI' });
  return candidates;
}

/** Every hook file the four agents read here, with at least one hook (or unreadable). */
export async function readHooks(input: HooksInput): Promise<HookFile[]> {
  const workspace = input.workspaceFolders[0];
  const candidates = [
    ...claudeCandidates(input, workspace),
    ...cursorCandidates(input, workspace),
    ...codexCandidates(input, workspace),
    ...(await copilotCandidates(input, workspace)),
  ];
  const files: HookFile[] = [];
  for (const candidate of candidates) {
    const read = await readHookFile(candidate.path, candidate.read);
    if (!read || (!read.hooks.length && !read.unreadable)) continue;
    // A settings file without hooks isn't a hook file: only flag unreadable dedicated hook files.
    const isSettingsFile = /settings(\.local)?\.json$|config\.toml$/.test(candidate.path);
    if (read.unreadable && isSettingsFile) continue;
    files.push({ path: candidate.path, scope: candidate.scope, agents: candidate.agents, note: candidate.note, hooks: read.hooks, unreadable: read.unreadable });
  }
  return files;
}
