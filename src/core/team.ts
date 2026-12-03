/**
 * Disk side of the team builder: finds Claude Code subagents, reads and writes
 * team.json, installs the bundled /team skill and agents, and reads whether
 * agent teams are switched on. Same write rules as skill installs: new files
 * with 'wx' and 0o644, replacements through a backup, nothing executed.
 *
 * Locations, verified against the Claude Code docs on 2026-12-02:
 * - subagents: `.claude/agents/` (project) and `~/.claude/agents/` (user);
 *   sub-folders are scanned and the `name` field is the identity; on a name
 *   clash the project wins (https://code.claude.com/docs/en/sub-agents).
 * - skills: `.claude/skills/` and `~/.claude/skills/`; on a name clash the
 *   personal one wins (https://code.claude.com/docs/en/skills).
 * - agent teams: `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` in the environment
 *   or a settings file's `env` (https://code.claude.com/docs/en/agent-teams).
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { listMarkdownFiles } from './commands';
import { parseFrontmatter } from './frontmatter';
import { placeStaged, timestamp } from './installer';
import { safeJoin, validateRelativePath } from './paths';
import { AGENT_COLORS, AGENT_TEAMS_ENV, AgentTeamsState, parseTeamConfig, serializeTeamConfig, TeamConfig, validateTeamConfig } from './team-config';
import { Issue, UserError } from './types';

export type TeamScope = 'workspace' | 'global';

export const TEAM_SKILL_NAME = 'team';
export const TEAM_CONFIG_FILE = 'team.json';

const AGENT_SCAN_MAX_DEPTH = 4;
const AGENT_SCAN_MAX_FILES = 300;
const AGENT_FILE_MAX_BYTES = 256 * 1024;
const TEMPLATE_MAX_FILES = 50;
const NEW_FILE_MODE = 0o644;

export interface TeamPaths {
  claudeDir: string;
  configFile: string;
  agentsDir: string;
  skillsDir: string;
}

/** `root` is a workspace folder, or the home folder for the user (global) scope. */
export function teamPaths(root: string): TeamPaths {
  const claudeDir = path.join(root, '.claude');
  return {
    claudeDir,
    configFile: path.join(claudeDir, TEAM_CONFIG_FILE),
    agentsDir: path.join(claudeDir, 'agents'),
    skillsDir: path.join(claudeDir, 'skills'),
  };
}

// ---------- agents ----------

export interface AgentRecord {
  name: string;
  file: string;
  scope: TeamScope;
  description?: string;
  model?: string;
  color?: string;
  tools?: string;
  issues: Issue[];
}

/** Reads every subagent file under each folder (recursively, bounded). Missing folders are skipped. */
export async function discoverAgents(folders: Array<{ dir: string; scope: TeamScope }>): Promise<AgentRecord[]> {
  const agents: AgentRecord[] = [];
  for (const folder of folders) {
    const files = await listMarkdownFiles(folder.dir, { maxDepth: AGENT_SCAN_MAX_DEPTH, maxFiles: AGENT_SCAN_MAX_FILES });
    const found = await Promise.all(files.map((file) => readAgentFile(file, folder.scope)));
    flagDuplicateNames(found);
    agents.push(...found);
  }
  return agents;
}

async function readAgentFile(file: string, scope: TeamScope): Promise<AgentRecord> {
  const fallbackName = path.basename(file).replace(/\.md$/i, '');
  const issues: Issue[] = [];
  const stat = await fs.stat(file);
  if (stat.size > AGENT_FILE_MAX_BYTES) {
    return { name: fallbackName, file, scope, issues: [{ severity: 'warning', code: 'agent-too-large', message: 'Agent file is larger than 256 KB; not read.' }] };
  }
  const parsed = parseFrontmatter(await fs.readFile(file, 'utf8'));
  if (parsed.error || !parsed.hasFrontmatter) {
    const reason = parsed.error ?? 'it has no YAML frontmatter';
    return { name: fallbackName, file, scope, issues: [{ severity: 'error', code: 'agent-frontmatter', message: `Claude Code can't read this agent: ${reason}.` }] };
  }
  const data = parsed.data;
  const textField = (key: string): string | undefined => (typeof data[key] === 'string' && data[key] !== '' ? (data[key] as string) : undefined);
  const name = textField('name');
  if (!name) issues.push({ severity: 'error', code: 'agent-name', message: '`name` is missing; Claude Code requires it.' });
  else if (name.includes(':')) issues.push({ severity: 'error', code: 'agent-name', message: '`name` cannot contain ":".' });
  const description = textField('description');
  if (!description) issues.push({ severity: 'error', code: 'agent-description', message: '`description` is missing; Claude Code requires it.' });
  const color = textField('color');
  if (color && !(AGENT_COLORS as readonly string[]).includes(color)) {
    issues.push({ severity: 'warning', code: 'agent-color', message: `\`color\` "${color}" is not one of: ${AGENT_COLORS.join(', ')}.` });
  }
  const tools = Array.isArray(data['tools']) ? (data['tools'] as unknown[]).join(', ') : textField('tools');
  return { name: name ?? fallbackName, file, scope, description, model: textField('model'), color, tools, issues };
}

function flagDuplicateNames(agents: AgentRecord[]): void {
  const byName = new Map<string, AgentRecord[]>();
  for (const agent of agents) byName.set(agent.name, [...(byName.get(agent.name) ?? []), agent]);
  for (const [name, sameName] of byName) {
    if (sameName.length < 2) continue;
    for (const agent of sameName) {
      agent.issues.push({ severity: 'warning', code: 'agent-duplicate', message: `${sameName.length} files in this folder are named "${name}"; Claude Code loads only one of them.` });
    }
  }
}

/** The agent Claude Code uses for a name: the project's before the user's. */
export function resolveAgent(name: string, agents: AgentRecord[]): AgentRecord | undefined {
  return agents.find((agent) => agent.name === name && agent.scope === 'workspace') ?? agents.find((agent) => agent.name === name && agent.scope === 'global');
}

// ---------- team.json ----------

export interface TeamConfigRead {
  exists: boolean;
  config?: TeamConfig;
  issues: Issue[];
}

export async function readTeamConfig(file: string): Promise<TeamConfigRead> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, issues: [] };
    return { exists: true, issues: [{ severity: 'error', code: 'team-read', message: `Can't read team.json: ${(error as Error).message}` }] };
  }
  return { exists: true, ...parseTeamConfig(text) };
}

/**
 * Writes team.json. A new file is created with 'wx'; an existing one is copied
 * to `backupRoot` first and replaced atomically (temp file + rename).
 */
export async function writeTeamConfig(file: string, config: TeamConfig, backupRoot: string): Promise<{ backupFile?: string }> {
  const checked = validateTeamConfig(config);
  if (!checked.config) {
    const firstError = checked.issues.find((issue) => issue.severity === 'error');
    throw new UserError(`The team has errors: ${firstError?.message ?? 'invalid team'}`, 'team-invalid');
  }
  const content = serializeTeamConfig(checked.config);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const existing = await fs.lstat(file).catch(() => null);
  if (!existing) {
    await fs.writeFile(file, content, { flag: 'wx', mode: NEW_FILE_MODE });
    return {};
  }
  if (existing.isSymbolicLink()) throw new UserError(`${file} is a symbolic link. Edit the file it points to by hand.`, 'team-symlink');
  if (!existing.isFile()) throw new UserError(`${file} is not a regular file.`, 'team-not-file');
  await fs.mkdir(backupRoot, { recursive: true });
  const backupFile = path.join(backupRoot, `${timestamp()}-${TEAM_CONFIG_FILE}`);
  await fs.copyFile(file, backupFile);
  const tempFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempFile, content, { flag: 'wx', mode: NEW_FILE_MODE });
    await fs.rename(tempFile, file);
  } catch (error) {
    await fs.rm(tempFile, { force: true }).catch(() => undefined);
    throw error;
  }
  return { backupFile };
}

// ---------- bundled templates ----------

export interface TemplateFile {
  /** POSIX path relative to the skill folder. */
  path: string;
  content: string;
}

export interface BundledAgent {
  name: string;
  fileName: string;
  description: string;
  color?: string;
  content: string;
}

export interface TeamTemplates {
  skillFiles: TemplateFile[];
  agents: BundledAgent[];
  defaultTeamText: string;
}

/** Reads templates/team: `skill/` (the /team skill folder) and `agents/` (one subagent per file). */
export async function loadTeamTemplates(templatesDir: string): Promise<TeamTemplates> {
  const skillDir = path.join(templatesDir, 'skill');
  const skillFiles: TemplateFile[] = [];
  const walk = async (dir: string, relative: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const relativePath = relative ? `${relative}/${entry.name}` : entry.name;
      validateRelativePath(relativePath);
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), relativePath);
      else if (entry.isFile()) skillFiles.push({ path: relativePath, content: await fs.readFile(path.join(dir, entry.name), 'utf8') });
      if (skillFiles.length > TEMPLATE_MAX_FILES) throw new Error('Too many files in the bundled /team skill.');
    }
  };
  await walk(skillDir, '');
  skillFiles.sort((first, second) => first.path.localeCompare(second.path));
  const defaultTeamFile = skillFiles.find((file) => file.path === 'default-team.json');
  if (!skillFiles.some((file) => file.path === 'SKILL.md') || !defaultTeamFile) {
    throw new Error(`The bundled /team skill in ${skillDir} is incomplete.`);
  }

  const agentsDir = path.join(templatesDir, 'agents');
  const agents: BundledAgent[] = [];
  for (const fileName of (await fs.readdir(agentsDir)).filter((name) => name.endsWith('.md')).sort()) {
    const content = await fs.readFile(path.join(agentsDir, fileName), 'utf8');
    const data = parseFrontmatter(content).data;
    agents.push({
      name: String(data['name'] ?? fileName.replace(/\.md$/, '')),
      fileName,
      description: String(data['description'] ?? ''),
      color: typeof data['color'] === 'string' ? data['color'] : undefined,
      content,
    });
  }
  return { skillFiles, agents, defaultTeamText: defaultTeamFile.content };
}

// ---------- /team skill ----------

export interface TeamSkillStatus {
  dir: string;
  exists: boolean;
  isSymlink: boolean;
  /** Every bundled file is present with the same content. */
  matchesBundled: boolean;
}

export async function teamSkillStatus(skillsDir: string, templates: TeamTemplates): Promise<TeamSkillStatus> {
  const dir = path.join(skillsDir, TEAM_SKILL_NAME);
  const stat = await fs.lstat(dir).catch(() => null);
  if (!stat) return { dir, exists: false, isSymlink: false, matchesBundled: false };
  let matchesBundled = true;
  for (const file of templates.skillFiles) {
    const installed = await fs.readFile(safeJoin(dir, file.path), 'utf8').catch(() => undefined);
    if (installed !== file.content) {
      matchesBundled = false;
      break;
    }
  }
  return { dir, exists: true, isSymlink: stat.isSymbolicLink(), matchesBundled };
}

/**
 * Installs the bundled skill as `<skillsDir>/team`. The files are staged
 * first; an existing folder (or link) goes to `backupRoot`, and a failure
 * restores it (placeStaged).
 */
export async function installTeamSkill(
  skillsDir: string,
  templates: TeamTemplates,
  deps: { backupRoot: string; stagingRoot: string },
): Promise<{ targetDir: string; backupDir?: string }> {
  const targetDir = path.join(skillsDir, TEAM_SKILL_NAME);
  const stagingDir = path.join(deps.stagingRoot, randomUUID(), TEAM_SKILL_NAME);
  try {
    for (const file of templates.skillFiles) {
      const destination = safeJoin(stagingDir, file.path);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, file.content, { flag: 'wx', mode: NEW_FILE_MODE });
    }
    const exists = (await fs.lstat(targetDir).catch(() => null)) !== null;
    const { backupDir } = await placeStaged({ stagingDir, location: { path: skillsDir }, targetDir, exists, backupRoot: deps.backupRoot });
    return { targetDir, backupDir };
  } finally {
    await fs.rm(path.dirname(stagingDir), { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------- bundled agents ----------

export interface AgentInstallItem {
  agent: BundledAgent;
  file: string;
  exists: boolean;
}

export async function planAgentInstall(agentsDir: string, templates: TeamTemplates, names: string[]): Promise<AgentInstallItem[]> {
  const wanted = new Set(names);
  const items: AgentInstallItem[] = [];
  for (const agent of templates.agents.filter((candidate) => wanted.has(candidate.name))) {
    const file = safeJoin(agentsDir, agent.fileName);
    const exists = (await fs.lstat(file).catch(() => null)) !== null;
    items.push({ agent, file, exists });
  }
  return items;
}

/** Creates the agent files that don't exist yet. Existing files are never touched, even if they changed in between. */
export async function installAgents(items: AgentInstallItem[]): Promise<{ created: string[]; kept: string[] }> {
  const created: string[] = [];
  const kept: string[] = [];
  for (const item of items) {
    await fs.mkdir(path.dirname(item.file), { recursive: true });
    try {
      await fs.writeFile(item.file, item.agent.content, { flag: 'wx', mode: NEW_FILE_MODE });
      created.push(item.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      kept.push(item.file);
    }
  }
  return { created, kept };
}

// ---------- agent teams setting ----------

export interface AgentTeamsStatus {
  state: AgentTeamsState;
  /** Settings file the value came from. */
  source?: string;
  /** Settings files that exist but aren't plain JSON (comments, errors): their value is unknown. */
  unreadable: string[];
}

/**
 * Reads `env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` from Claude Code settings
 * files, highest precedence first (local, project, user). The shell where
 * `claude` starts can also set it; that is invisible from here.
 */
export async function readAgentTeamsSetting(settingsFiles: string[]): Promise<AgentTeamsStatus> {
  const unreadable: string[] = [];
  for (const file of settingsFiles) {
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch {
      continue;
    }
    let settings: unknown;
    try {
      settings = JSON.parse(text);
    } catch {
      unreadable.push(file);
      continue;
    }
    const env = typeof settings === 'object' && settings !== null ? (settings as { env?: unknown }).env : undefined;
    const value = typeof env === 'object' && env !== null ? (env as Record<string, unknown>)[AGENT_TEAMS_ENV] : undefined;
    if (value === undefined) continue;
    return { state: String(value) === '1' ? 'enabled' : 'disabled', source: file, unreadable };
  }
  return { state: unreadable.length ? 'unknown' : 'unset', unreadable };
}
