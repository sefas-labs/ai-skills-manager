import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { readJsonMcpServers, type McpServerInfo } from './customizations';
import { parseHooksObject, type HookHandler } from './hooks';
import type { ClaudePlugin } from './plugin-commands';

/**
 * Everything one Claude Code plugin brings, read-only. Default locations at the plugin
 * root ✅ code.claude.com/docs/en/plugins-reference (checked 2026-12-03): `skills/`,
 * `commands/`, `agents/`, `hooks/hooks.json`, `.mcp.json`, `output-styles/`, `monitors/`
 * and `bin/` (executables added to the Bash PATH). In `.claude-plugin/plugin.json`,
 * `agents` replaces `agents/` while `hooks` and `mcpServers` merge into the default
 * files: those manifest values aren't read here, only pointed out.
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
const MANIFEST_KEYS_NOT_READ: Array<[key: string, what: string]> = [
  ['agents', 'its own agents path (replaces agents/)'],
  ['hooks', 'more hooks (merged with hooks/hooks.json)'],
  ['mcpServers', 'more MCP servers (merged with .mcp.json)'],
];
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

async function readPluginHooks(root: string): Promise<HookHandler[]> {
  try {
    return parseHooksObject(JSON.parse(await fs.readFile(path.join(root, 'hooks', 'hooks.json'), 'utf8')));
  } catch {
    return [];
  }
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
  components.agents = (await namesIn(path.join(root, 'agents'), (name, isFile) => isFile && name.endsWith('.md'))).map((name) => name.slice(0, -'.md'.length));
  components.hooks = await readPluginHooks(root);
  components.mcpServers = (await readJsonMcpServers(path.join(root, '.mcp.json'))) ?? [];
  components.binFiles = await namesIn(path.join(root, 'bin'), (_name, isFile) => isFile);
  const manifest = await readManifest(root);
  for (const [key, what] of MANIFEST_KEYS_NOT_READ) {
    if (manifest[key] !== undefined) components.notes.push(`plugin.json declares ${what}: not shown here, open plugin.json to see it.`);
  }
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
