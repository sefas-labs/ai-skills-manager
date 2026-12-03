/* Claude Code plugins, read-only: which ones are enabled for a folder, and the
 * skills and commands each enabled plugin adds. Nothing here writes or runs
 * anything from a plugin.
 *
 * Docs checked 2026-12-02:
 *  - https://code.claude.com/docs/en/plugins-reference: default folders `skills/`
 *    (one `<name>/SKILL.md` each) and `commands/` (flat Markdown files). The
 *    manifest's `skills` paths ADD to `skills/`; its `commands` (a path, an array
 *    of paths, or an object map name → { source | content }) REPLACES `commands/`.
 *  - https://code.claude.com/docs/en/plugins/loading: plugins root `~/.claude/plugins`
 *    (or CLAUDE_CODE_PLUGIN_CACHE_DIR); `installed_plugins.json` records each install
 *    with its scope, installPath and version.
 *  - https://code.claude.com/docs/en/discover-plugins: `enabledPlugins`
 *    ("name@marketplace": true | false) in user, project and local settings; local
 *    overrides project, project overrides user. Managed settings aren't read here.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { CommandCandidate, firstParagraph, readMarkdownInfo } from './commands';
import { isPathInside, pathKey } from './paths';
import type { Issue } from './types';

export const PLUGINS_ROOT_ENV = 'CLAUDE_CODE_PLUGIN_CACHE_DIR';
export const INSTALLED_PLUGINS_FILE = 'installed_plugins.json';
const MANIFEST_FILE = path.join('.claude-plugin', 'plugin.json');
const DEFAULT_SKILLS_DIR = 'skills';
const DEFAULT_COMMANDS_DIR = 'commands';
const ROOT_SKILL_FILE = 'SKILL.md';
const JSON_MAX_BYTES = 1024 * 1024;
const MAX_ENTRIES_PER_DIR = 300;

export type SettingsScope = 'local' | 'project' | 'user';

export interface SettingsFile {
  file: string;
  scope: SettingsScope;
}

export interface ClaudePlugin {
  /** `name@marketplace`, as in installed_plugins.json and enabledPlugins. */
  id: string;
  /** Namespace of its commands: the manifest `name`, else the part of the id before `@`. */
  name: string;
  version?: string;
  installPath?: string;
  enabled: boolean;
  /** Settings file whose `enabledPlugins` decided `enabled`; unset when no file mentions the plugin. */
  decidedBy?: string;
  /** Skills and commands, read only for enabled plugins. */
  candidates: CommandCandidate[];
  issues: Issue[];
}

export interface PluginScan {
  plugins: ClaudePlugin[];
  issues: Issue[];
}

interface InstallRecord {
  scope?: string;
  installPath: string;
  version?: string;
  projectPath?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const optionalText = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

/** Reads a JSON file. A missing file gives undefined; anything else wrong becomes an issue. */
async function readJson(file: string, issues: Issue[], unreadableMessage: string): Promise<unknown> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > JSON_MAX_BYTES) {
    issues.push({ severity: 'warning', code: 'plugins-json', message: `${file} is not a file under 1 MB. ${unreadableMessage}` });
    return undefined;
  }
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    issues.push({ severity: 'warning', code: 'plugins-json', message: `${file} isn't plain JSON. ${unreadableMessage}` });
    return undefined;
  }
}

async function readInstalledPlugins(file: string, issues: Issue[]): Promise<Map<string, InstallRecord[]>> {
  const installs = new Map<string, InstallRecord[]>();
  const json = await readJson(file, issues, 'Installed plugins are not listed.');
  if (json === undefined) return installs;
  const plugins = isRecord(json) ? json['plugins'] : undefined;
  if (!isRecord(plugins)) {
    issues.push({ severity: 'warning', code: 'plugins-format', message: `${file} has a format this extension doesn't know. Installed plugins are not listed.` });
    return installs;
  }
  for (const [id, value] of Object.entries(plugins)) {
    const entries = Array.isArray(value) ? value : [value];
    const records: InstallRecord[] = [];
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry['installPath'] !== 'string' || !path.isAbsolute(entry['installPath'])) continue;
      records.push({
        scope: optionalText(entry['scope']),
        installPath: entry['installPath'],
        version: optionalText(entry['version']),
        projectPath: optionalText(entry['projectPath']),
      });
    }
    if (records.length) installs.set(id, records);
  }
  return installs;
}

/** `enabledPlugins` merged key by key: the first file (highest precedence) that mentions a plugin decides. */
async function readEnabledPlugins(files: SettingsFile[], issues: Issue[]): Promise<Map<string, { enabled: boolean; file: string }>> {
  const decisions = new Map<string, { enabled: boolean; file: string }>();
  for (const settings of files) {
    const json = await readJson(settings.file, issues, 'Its enabledPlugins are not read.');
    const enabledPlugins = isRecord(json) ? json['enabledPlugins'] : undefined;
    if (!isRecord(enabledPlugins)) continue;
    for (const [id, value] of Object.entries(enabledPlugins)) {
      if (decisions.has(id) || typeof value !== 'boolean') continue;
      decisions.set(id, { enabled: value, file: settings.file });
    }
  }
  return decisions;
}

/** The install for this workspace if there is one, else the user-wide one. */
function pickInstall(records: InstallRecord[], workspaceFolder: string | undefined): InstallRecord | undefined {
  const forWorkspace = workspaceFolder
    ? records.find((record) => record.projectPath !== undefined && pathKey(record.projectPath) === pathKey(workspaceFolder))
    : undefined;
  return forWorkspace ?? records.find((record) => record.scope === 'user') ?? records[0];
}

/** A manifest path, resolved inside the plugin folder; paths that leave it are reported and dropped. */
function insidePlugin(root: string, relative: unknown, field: string, plugin: ClaudePlugin): string | undefined {
  if (typeof relative !== 'string' || relative.trim() === '') {
    plugin.issues.push({ severity: 'warning', code: 'plugin-manifest', message: `plugin.json: an entry of \`${field}\` is not a path; ignored.` });
    return undefined;
  }
  const resolved = path.resolve(root, relative);
  if (!isPathInside(resolved, root, true)) {
    plugin.issues.push({ severity: 'warning', code: 'plugin-manifest', message: `plugin.json: \`${field}\` path "${relative}" points outside the plugin; ignored.` });
    return undefined;
  }
  return resolved;
}

function manifestPaths(root: string, value: unknown, field: string, plugin: ClaudePlugin): string[] {
  const entries = Array.isArray(value) ? value : [value];
  return entries.flatMap((entry) => insidePlugin(root, entry, field, plugin) ?? []);
}

async function isFile(file: string): Promise<boolean> {
  return (await fs.stat(file).catch(() => null))?.isFile() ?? false;
}

async function isDirectory(dir: string): Promise<boolean> {
  return (await fs.stat(dir).catch(() => null))?.isDirectory() ?? false;
}

async function pluginSkill(file: string, fallbackName: string, plugin: ClaudePlugin, dirName?: string): Promise<CommandCandidate> {
  const info = await readMarkdownInfo(file);
  const name = info.name ?? fallbackName;
  return { ...info.fields, name, dirName: dirName && dirName !== name ? dirName : undefined, source: 'plugin-skill', plugin: plugin.name, file, issues: info.issues };
}

/** `<dir>/<skill>/SKILL.md` for each sub-folder; a missing folder gives []. */
async function readSkillsDir(dir: string, plugin: ClaudePlugin): Promise<CommandCandidate[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const candidates: CommandCandidate[] = [];
  const folders = entries.filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()));
  for (const entry of folders.sort((first, second) => first.name.localeCompare(second.name)).slice(0, MAX_ENTRIES_PER_DIR)) {
    const skillFile = path.join(dir, entry.name, ROOT_SKILL_FILE);
    if (await isFile(skillFile)) candidates.push(await pluginSkill(skillFile, entry.name, plugin, entry.name));
  }
  return candidates;
}

/** Flat Markdown command files: the `.md` files directly inside `dir`. */
async function flatMarkdownFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => path.join(dir, entry.name))
    .sort()
    .slice(0, MAX_ENTRIES_PER_DIR);
}

async function pluginCommandFromFile(file: string, plugin: ClaudePlugin): Promise<CommandCandidate> {
  const info = await readMarkdownInfo(file);
  const name = path.basename(file).replace(/\.md$/i, '');
  return { ...info.fields, name, source: 'plugin-command', plugin: plugin.name, file, issues: info.issues };
}

async function readPluginCommands(root: string, value: unknown, plugin: ClaudePlugin): Promise<CommandCandidate[]> {
  if (value === undefined || value === null) {
    const files = await flatMarkdownFiles(path.join(root, DEFAULT_COMMANDS_DIR));
    return Promise.all(files.map((file) => pluginCommandFromFile(file, plugin)));
  }
  if (isRecord(value)) return readCommandMap(root, value, plugin);
  const candidates: CommandCandidate[] = [];
  for (const target of manifestPaths(root, value, 'commands', plugin)) {
    if (target.toLowerCase().endsWith('.md') && (await isFile(target))) candidates.push(await pluginCommandFromFile(target, plugin));
    else if (await isDirectory(target)) candidates.push(...(await Promise.all((await flatMarkdownFiles(target)).map((file) => pluginCommandFromFile(file, plugin)))));
  }
  return candidates;
}

/** The object form: each key is a command name; each value sets exactly one of `source` or `content`. */
async function readCommandMap(root: string, commands: Record<string, unknown>, plugin: ClaudePlugin): Promise<CommandCandidate[]> {
  const candidates: CommandCandidate[] = [];
  for (const [name, spec] of Object.entries(commands)) {
    if (!isRecord(spec)) continue;
    const source = optionalText(spec['source']);
    const content = typeof spec['content'] === 'string' ? spec['content'] : undefined;
    if ((source === undefined) === (content === undefined)) {
      plugin.issues.push({ severity: 'warning', code: 'plugin-manifest', message: `plugin.json: command "${name}" must set exactly one of \`source\` or \`content\`; ignored.` });
      continue;
    }
    const description = optionalText(spec['description']);
    const argumentHint = optionalText(spec['argumentHint']);
    if (content !== undefined) {
      candidates.push({ name, source: 'plugin-command', plugin: plugin.name, description: description ?? firstParagraph(content), argumentHint, userInvocable: true, modelInvocable: true, issues: [] });
      continue;
    }
    const file = insidePlugin(root, source, `commands.${name}.source`, plugin);
    if (!file) continue;
    const info = await readMarkdownInfo(file);
    candidates.push({
      ...info.fields,
      name,
      source: 'plugin-command',
      plugin: plugin.name,
      file,
      description: description ?? info.fields.description,
      argumentHint: argumentHint ?? info.fields.argumentHint,
      issues: info.issues,
    });
  }
  return candidates;
}

async function readPluginComponents(plugin: ClaudePlugin, root: string): Promise<void> {
  if (!(await isDirectory(root))) {
    plugin.issues.push({ severity: 'warning', code: 'plugin-missing', message: `The install folder doesn't exist: ${root}` });
    return;
  }
  const manifestIssues: Issue[] = [];
  const manifestJson = await readJson(path.join(root, MANIFEST_FILE), manifestIssues, 'Default folders are used.');
  plugin.issues.push(...manifestIssues);
  const manifest = isRecord(manifestJson) ? manifestJson : {};
  plugin.name = optionalText(manifest['name']) ?? plugin.name;
  plugin.version ??= optionalText(manifest['version']);

  const skillDirs = [path.join(root, DEFAULT_SKILLS_DIR)];
  if (manifest['skills'] !== undefined && manifest['skills'] !== null) skillDirs.push(...manifestPaths(root, manifest['skills'], 'skills', plugin));
  const seen = new Set<string>();
  for (const dir of skillDirs) {
    if (seen.has(pathKey(dir))) continue;
    seen.add(pathKey(dir));
    plugin.candidates.push(...(await readSkillsDir(dir, plugin)));
  }
  const rootSkill = path.join(root, ROOT_SKILL_FILE);
  if (await isFile(rootSkill)) plugin.candidates.push(await pluginSkill(rootSkill, plugin.name, plugin));

  plugin.candidates.push(...(await readPluginCommands(root, manifest['commands'], plugin)));
}

/**
 * Lists installed and enabled plugins. `settingsFiles` go highest precedence
 * first (local, project, user). Only enabled plugins have their files read.
 */
export async function scanClaudePlugins(options: { pluginsRoot: string; settingsFiles: SettingsFile[]; workspaceFolder?: string }): Promise<PluginScan> {
  const issues: Issue[] = [];
  const installed = await readInstalledPlugins(path.join(options.pluginsRoot, INSTALLED_PLUGINS_FILE), issues);
  const decisions = await readEnabledPlugins(options.settingsFiles, issues);
  const ids = [...new Set([...installed.keys(), ...decisions.keys()])].sort((first, second) => first.localeCompare(second));
  const plugins: ClaudePlugin[] = [];
  for (const id of ids) {
    const decision = decisions.get(id);
    const install = pickInstall(installed.get(id) ?? [], options.workspaceFolder);
    const plugin: ClaudePlugin = {
      id,
      name: id.split('@')[0] || id,
      version: install?.version,
      installPath: install?.installPath,
      enabled: decision?.enabled === true,
      decidedBy: decision?.file,
      candidates: [],
      issues: [],
    };
    if (plugin.enabled && !install) {
      plugin.issues.push({ severity: 'warning', code: 'plugin-not-installed', message: `Enabled in settings, but not in ${INSTALLED_PLUGINS_FILE}.` });
    } else if (plugin.enabled && install) {
      await readPluginComponents(plugin, install.installPath);
    }
    plugins.push(plugin);
  }
  return { plugins, issues };
}
