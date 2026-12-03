import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { mcpServersFromMap, readJsonMcpServers, type McpServerInfo } from './customizations';
import { parseHooksObject, type HookHandler } from './hooks';
import { isPathInside, pathKey } from './paths';
import type { ClaudePlugin } from './plugin-commands';

/**
 * Everything one Claude Code plugin brings, read-only. Default locations at the plugin
 * root ✅ code.claude.com/docs/en/plugins-reference (checked 2026-12-03): `skills/`,
 * `commands/`, `agents/`, `hooks/hooks.json`, `.mcp.json`, `output-styles/`, `monitors/`
 * and `bin/` (executables added to the Bash PATH). In `.claude-plugin/plugin.json`
 * (same page, same date): `agents` (one `.md` path or a list) replaces `agents/`;
 * `hooks` (a `.json` path, an inline event map or a list of both) and `mcpServers`
 * (a `.json` path, an inline map or a list; `.mcpb`/`.dxt` bundles and URLs too) merge
 * with the default files. Paths are relative, start with `./` and stay inside the
 * plugin: any other path is skipped and pointed out, never followed.
 */
export interface PluginComponents {
  id: string;
  name: string;
  version?: string;
  enabled: boolean;
  decidedBy?: string;
  installPath?: string;
  skills: string[];
  commands: string[];
  agents: string[];
  hooks: HookHandler[];
  mcpServers: McpServerInfo[];
  /** Files in `bin/`: Claude Code puts them on the PATH of its Bash tool. */
  binFiles: string[];
  notes: string[];
}

const MANIFEST_FILE = path.join('.claude-plugin', 'plugin.json');
const DEFAULT_HOOKS_FILE = path.join('hooks', 'hooks.json');
const DEFAULT_MCP_FILE = '.mcp.json';
const MANIFEST_PATH_PREFIX = './';
const MD_EXTENSION = '.md';
const JSON_EXTENSION = '.json';
const MAX_LISTED_ENTRIES = 200;

async function namesIn(dir: string, matches: (name: string, isFile: boolean) => boolean): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => !entry.name.startsWith('.') && matches(entry.name, entry.isFile()))
    .map((entry) => entry.name)
    .sort()
    .slice(0, MAX_LISTED_ENTRIES);
}

async function readManifest(root: string): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(root, MANIFEST_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);
const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A manifest path → the file it names, only when it starts with `./`, exists and
 * (following links) stays inside the plugin. Otherwise a note says why it was skipped.
 */
async function manifestFile(root: string, value: string, key: string, notes: string[]): Promise<string | undefined> {
  const skip = (why: string) => {
    notes.push(`plugin.json ${key}: "${value}" ${why}, skipped.`);
    return undefined;
  };
  if (!value.startsWith(MANIFEST_PATH_PREFIX)) return skip('is not a ./ path inside the plugin');
  const file = path.resolve(root, value);
  if (!isPathInside(file, root)) return skip('points outside the plugin');
  const [realRoot, realFile] = await Promise.all([fs.realpath(root).catch(() => root), fs.realpath(file).catch(() => undefined)]);
  if (!realFile) return skip('does not exist');
  if (!isPathInside(realFile, realRoot)) return skip('is a link that points outside the plugin');
  return file;
}

const isDefaultFile = (root: string, file: string, defaultFile: string) => pathKey(file) === pathKey(path.join(root, defaultFile));

async function manifestHooks(root: string, value: unknown, notes: string[]): Promise<HookHandler[]> {
  const hooks: HookHandler[] = [];
  for (const entry of asList(value)) {
    if (isPlainObject(entry)) {
      hooks.push(...parseHooksObject({ hooks: entry }));
      continue;
    }
    if (typeof entry !== 'string') continue;
    const file = await manifestFile(root, entry, 'hooks', notes);
    // Pointing at hooks/hooks.json again would list its hooks twice.
    if (file && !isDefaultFile(root, file, DEFAULT_HOOKS_FILE)) hooks.push(...parseHooksObject(await readJson(file)));
  }
  return hooks;
}

async function manifestMcpServers(root: string, value: unknown, notes: string[]): Promise<McpServerInfo[]> {
  const servers: McpServerInfo[] = [];
  for (const entry of asList(value)) {
    if (isPlainObject(entry)) {
      servers.push(...mcpServersFromMap(entry));
      continue;
    }
    if (typeof entry !== 'string') continue;
    if (!entry.endsWith(JSON_EXTENSION)) {
      notes.push(`plugin.json mcpServers: "${entry}" (a bundle or URL) is not read here.`);
      continue;
    }
    const file = await manifestFile(root, entry, 'mcpServers', notes);
    if (!file || isDefaultFile(root, file, DEFAULT_MCP_FILE)) continue;
    const json = await readJson(file);
    // ⚠️ The docs don't show this file: read it like .mcp.json, or as a bare name → config map.
    const map = isPlainObject(json) && isPlainObject(json['mcpServers']) ? json['mcpServers'] : json;
    servers.push(...mcpServersFromMap(map));
  }
  return servers;
}

async function manifestAgents(root: string, value: unknown, notes: string[]): Promise<string[]> {
  const agents: string[] = [];
  for (const entry of asList(value)) {
    if (typeof entry !== 'string') continue;
    if (!entry.endsWith(MD_EXTENSION)) {
      notes.push(`plugin.json agents: "${entry}" is not a .md file, skipped.`);
      continue;
    }
    const file = await manifestFile(root, entry, 'agents', notes);
    if (file) agents.push(path.basename(file, MD_EXTENSION));
  }
  return agents;
}

function uniqueByName(servers: McpServerInfo[]): McpServerInfo[] {
  const byName = new Map<string, McpServerInfo>();
  for (const server of servers) if (!byName.has(server.name)) byName.set(server.name, server);
  return [...byName.values()];
}

export async function inventoryPlugin(plugin: ClaudePlugin): Promise<PluginComponents> {
  const fromCandidates = (source: string) =>
    plugin.candidates.filter((candidate) => candidate.source === source).map((candidate) => `${plugin.name}:${candidate.name}`);
  const components: PluginComponents = {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    enabled: plugin.enabled,
    decidedBy: plugin.decidedBy,
    installPath: plugin.installPath,
    skills: fromCandidates('plugin-skill'),
    commands: fromCandidates('plugin-command'),
    agents: [],
    hooks: [],
    mcpServers: [],
    binFiles: [],
    notes: [],
  };
  const root = plugin.installPath;
  // Disabled plugins load nothing: their files aren't read (as in the Commands tab).
  if (!root || !plugin.enabled) return components;
  const manifest = await readManifest(root);
  const notes = components.notes;
  const defaultAgents = (await namesIn(path.join(root, 'agents'), (name, isFile) => isFile && name.endsWith(MD_EXTENSION))).map((name) => name.slice(0, -MD_EXTENSION.length));
  components.agents = manifest['agents'] === undefined ? defaultAgents : await manifestAgents(root, manifest['agents'], notes);
  const defaultHooks = parseHooksObject(await readJson(path.join(root, DEFAULT_HOOKS_FILE)));
  components.hooks = [...defaultHooks, ...(await manifestHooks(root, manifest['hooks'] ?? [], notes))];
  const defaultServers = (await readJsonMcpServers(path.join(root, DEFAULT_MCP_FILE))) ?? [];
  components.mcpServers = uniqueByName([...defaultServers, ...(await manifestMcpServers(root, manifest['mcpServers'] ?? [], notes))]);
  components.binFiles = await namesIn(path.join(root, 'bin'), (_name, isFile) => isFile);
  return components;
}

/** MCP server names a plugin brings that are also configured in your own files for Claude Code. */
export function pluginMcpClashes(plugins: PluginComponents[], ownServerNames: Set<string>): Array<{ plugin: string; server: string }> {
  const clashes: Array<{ plugin: string; server: string }> = [];
  for (const plugin of plugins) {
    for (const server of plugin.mcpServers) {
      if (ownServerNames.has(server.name)) clashes.push({ plugin: plugin.name, server: server.name });
    }
  }
  return clashes;
}
