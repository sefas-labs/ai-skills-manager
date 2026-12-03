/* Slash commands Claude Code offers in a folder: skills, `.claude/commands`
 * files, plugin skills and commands, and skills synced from claude.ai.
 *
 * Naming and clash rules from https://code.claude.com/docs/en/skills (checked
 * 2026-12-02, "How a skill gets its command name" and "Resolve skills that
 * share a name"):
 *  - `~/.claude/skills/<dir>` and `.claude/skills/<dir>` → `/<name>` (frontmatter
 *    `name`, else the folder name). The folder name also invokes the skill.
 *  - Personal wins over project, and a skill wins over a `.claude/commands` file.
 *  - `.claude/commands/frontend/component.md` → `/frontend:component`.
 *  - A nested `<subdir>/.claude/skills/<dir>` whose name clashes runs as `/<subdir>:<dir>`.
 *  - Plugin skills and commands → `/<plugin>:<name>`; they never clash with the above.
 *  - Synced from claude.ai → `/anthropic-skills:<name>`, and `/<name>` while nothing else uses it.
 *  - `user-invocable: false`: hidden from the / menu, and typing it doesn't run it.
 *  - `disable-model-invocation: true`: only you can run it.
 *  - Claude Code doesn't load a skill or command of yours named ship, ship-local
 *    or steward where its bundled /ship is available.
 * ❓ `~/.claude/commands` isn't in the current docs (older docs listed it). It is
 *    listed, and the dashboard marks it as unverified.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parseFrontmatter } from './frontmatter';
import type { Issue, ResolvedLocation, SkillRecord } from './types';

export const SYNCED_SKILL_PREFIX = 'anthropic-skills';
export const RESERVED_COMMAND_NAMES: readonly string[] = ['ship', 'ship-local', 'steward'];
export const COMMAND_FILE_MAX_BYTES = 256 * 1024;
const COMMAND_SCAN_MAX_DEPTH = 4;
const COMMAND_SCAN_MAX_FILES = 300;
const DESCRIPTION_FALLBACK_MAX_CHARS = 200;

export type CommandSource =
  | 'personal-skill'
  | 'project-skill'
  | 'nested-skill'
  | 'personal-command'
  | 'project-command'
  | 'plugin-skill'
  | 'plugin-command'
  | 'synced-skill';

/** Display order: what you wrote, then plugins, then claude.ai. */
export const SOURCE_ORDER: readonly CommandSource[] = [
  'personal-skill',
  'personal-command',
  'project-skill',
  'nested-skill',
  'project-command',
  'plugin-skill',
  'plugin-command',
  'synced-skill',
];

export const SOURCE_LABEL: Record<CommandSource, string> = {
  'personal-skill': 'personal skill',
  'project-skill': 'project skill',
  'nested-skill': 'nested project skill',
  'personal-command': 'personal command file',
  'project-command': 'project command file',
  'plugin-skill': 'plugin skill',
  'plugin-command': 'plugin command',
  'synced-skill': 'skill synced from claude.ai',
};

const YOUR_SOURCES: ReadonlySet<CommandSource> = new Set(['personal-skill', 'project-skill', 'nested-skill', 'personal-command', 'project-command']);

export interface InvocationFields {
  description?: string;
  argumentHint?: string;
  /** false (`user-invocable: false`): hidden from the / menu; only Claude uses it. */
  userInvocable: boolean;
  /** false (`disable-model-invocation: true`): Claude never runs it on its own. */
  modelInvocable: boolean;
}

export interface CommandCandidate extends InvocationFields {
  /** Name without the slash and without the prefix Claude Code adds. */
  name: string;
  source: CommandSource;
  /** Skill folder name, when it differs from `name` (it invokes the skill too). */
  dirName?: string;
  file?: string;
  skillId?: string;
  /** Plugin namespace, for plugin skills and commands. */
  plugin?: string;
  /** Nested skills: the sub-folder relative to the workspace folder, e.g. `apps/web`. */
  nestedIn?: string;
  issues: Issue[];
}

export interface SlashCommand extends InvocationFields {
  /** What you type, slash included. */
  command: string;
  /** Other names that run the same thing. */
  aliases: string[];
  source: CommandSource;
  file?: string;
  skillId?: string;
  plugin?: string;
  /** What runs under `command` instead, when something else wins the name. */
  shadowedBy?: { source: CommandSource; file?: string };
  issues: Issue[];
}

export interface SlashCommandList {
  /** Everything you can type; entries that lose their name carry `shadowedBy`. */
  commands: SlashCommand[];
  /** Skills with `user-invocable: false`: loaded for Claude, not in the / menu. */
  claudeOnly: SlashCommand[];
}

// ---------- frontmatter ----------

const isTrue = (value: unknown): boolean => value === true || value === 'true';
const isFalse = (value: unknown): boolean => value === false || value === 'false';

/** The frontmatter fields that change how a skill or command is invoked. `body` gives a fallback description. */
export function invocationFields(data: Record<string, unknown>, body = ''): InvocationFields {
  const text = (key: string): string | undefined => {
    const value = data[key];
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
  };
  return {
    description: text('description') ?? firstParagraph(body),
    argumentHint: text('argument-hint'),
    userInvocable: !isFalse(data['user-invocable']),
    modelInvocable: !isTrue(data['disable-model-invocation']),
  };
}

export function firstParagraph(markdown: string): string | undefined {
  const paragraph = markdown.trim().split(/\n\s*\n/)[0]?.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  if (!paragraph) return undefined;
  if (paragraph.length <= DESCRIPTION_FALLBACK_MAX_CHARS) return paragraph;
  return `${paragraph.slice(0, DESCRIPTION_FALLBACK_MAX_CHARS - 1)}…`;
}

export interface MarkdownInfo {
  fields: InvocationFields;
  /** The frontmatter `name`, when set. */
  name?: string;
  issues: Issue[];
}

/** Reads a SKILL.md or command file (bounded). Problems come back as issues, never as exceptions. */
export async function readMarkdownInfo(file: string): Promise<MarkdownInfo> {
  const defaults: InvocationFields = { userInvocable: true, modelInvocable: true };
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) {
    return { fields: defaults, issues: [{ severity: 'error', code: 'command-read', message: "Can't read this file." }] };
  }
  if (stat.size > COMMAND_FILE_MAX_BYTES) {
    return { fields: defaults, issues: [{ severity: 'warning', code: 'command-too-large', message: 'The file is larger than 256 KB; it was not read.' }] };
  }
  const parsed = parseFrontmatter(await fs.readFile(file, 'utf8'));
  if (parsed.error) {
    return { fields: defaults, issues: [{ severity: 'error', code: 'command-frontmatter', message: `The frontmatter can't be read: ${parsed.error}.` }] };
  }
  const name = parsed.data['name'];
  return { fields: invocationFields(parsed.data, parsed.body), name: typeof name === 'string' && name.trim() ? name.trim() : undefined, issues: [] };
}

// ---------- files ----------

/** Markdown files under `root`, sorted, skipping dot-folders. Bounded in depth and count; a missing folder gives []. */
export async function listMarkdownFiles(root: string, limits: { maxDepth: number; maxFiles: number }): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > limits.maxDepth) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((first, second) => first.name.localeCompare(second.name))) {
      if (files.length >= limits.maxFiles) return;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.')) await walk(fullPath, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) files.push(fullPath);
    }
  };
  await walk(root, 0);
  return files;
}

export interface CommandFolder {
  dir: string;
  source: 'personal-command' | 'project-command';
}

/** `frontend/component.md` inside `root` → `frontend:component`. */
export function commandNameFor(root: string, file: string): string {
  return path.relative(root, file).replace(/\.md$/i, '').split(path.sep).join(':');
}

/** Reads every `.claude/commands`-style folder. Missing folders are skipped. */
export async function scanCommandFolders(folders: CommandFolder[]): Promise<CommandCandidate[]> {
  const candidates: CommandCandidate[] = [];
  for (const folder of folders) {
    const files = await listMarkdownFiles(folder.dir, { maxDepth: COMMAND_SCAN_MAX_DEPTH, maxFiles: COMMAND_SCAN_MAX_FILES });
    for (const file of files) {
      const info = await readMarkdownInfo(file);
      candidates.push({ ...info.fields, name: commandNameFor(folder.dir, file), source: folder.source, file, issues: info.issues });
    }
  }
  return candidates;
}

// ---------- skills from the inventory ----------

function skillSource(skill: SkillRecord, location: ResolvedLocation | undefined): CommandSource {
  if (location?.origin === 'plugin') return 'plugin-skill';
  if (skill.managed === 'synced') return 'synced-skill';
  if (location?.origin === 'nested') return 'nested-skill';
  if (skill.scope === 'workspace') return 'project-skill';
  return 'personal-skill';
}

/** The scanned skills Claude Code loads, as command candidates. */
export function skillCandidates(skills: SkillRecord[], locations: ResolvedLocation[], claudeProviderId: string): CommandCandidate[] {
  const locationById = new Map(locations.map((location) => [location.id, location]));
  const candidates: CommandCandidate[] = [];
  for (const skill of skills) {
    if (!skill.visibleTo.includes(claudeProviderId)) continue;
    const location = locationById.get(skill.locationId);
    const source = skillSource(skill, location);
    candidates.push({
      ...invocationFields(skill.frontmatter),
      description: skill.description,
      name: skill.name,
      source,
      dirName: skill.dirName !== skill.name ? skill.dirName : undefined,
      file: skill.skillFile || undefined,
      skillId: skill.id,
      plugin: source === 'plugin-skill' ? (skill.namespace ?? location?.namespace) : undefined,
      nestedIn: source === 'nested-skill' ? location?.appliesTo?.replace(/\\/g, '/') : undefined,
      issues: skill.issues.filter((issue) => issue.severity === 'error'),
    });
  }
  return candidates;
}

// ---------- names and clashes ----------

function sourceRank(source: CommandSource): number {
  return SOURCE_ORDER.indexOf(source);
}

function byPrecedence(first: CommandCandidate, second: CommandCandidate): number {
  return sourceRank(first.source) - sourceRank(second.source) || (first.file ?? '').localeCompare(second.file ?? '') || first.name.localeCompare(second.name);
}

function aliasesOf(candidate: CommandCandidate): string[] {
  if (candidate.source === 'synced-skill') return [`/${candidate.name}`];
  const isLocalSkill = candidate.source === 'personal-skill' || candidate.source === 'project-skill';
  return isLocalSkill && candidate.dirName ? [`/${candidate.dirName}`] : [];
}

/**
 * Applies Claude Code's naming and precedence rules (see the top of this file):
 * every candidate gets the command you type, and those that lose a clash are
 * kept but marked `shadowedBy`.
 */
export function buildSlashCommands(candidates: CommandCandidate[]): SlashCommandList {
  const ordered = [...candidates].sort(byPrecedence);
  const owners = new Map<string, SlashCommand>();
  const built: Array<{ entry: SlashCommand; candidate: CommandCandidate }> = [];

  const claim = (candidate: CommandCandidate, command: string): void => {
    const entry: SlashCommand = {
      command,
      aliases: [],
      source: candidate.source,
      description: candidate.description,
      argumentHint: candidate.argumentHint,
      userInvocable: candidate.userInvocable,
      modelInvocable: candidate.modelInvocable,
      file: candidate.file,
      skillId: candidate.skillId,
      plugin: candidate.plugin,
      issues: [...candidate.issues],
    };
    const owner = owners.get(command);
    if (owner) entry.shadowedBy = { source: owner.source, file: owner.file };
    else owners.set(command, entry);
    built.push({ entry, candidate });
  };
  const ofSources = (...sources: CommandSource[]) => ordered.filter((candidate) => sources.includes(candidate.source));

  // Your skills: personal before project. Nested skills take a prefix when their name is taken.
  for (const candidate of ofSources('personal-skill', 'project-skill')) claim(candidate, `/${candidate.name}`);
  const nested = ofSources('nested-skill');
  const nestedNameCount = new Map<string, number>();
  for (const candidate of nested) nestedNameCount.set(candidate.name, (nestedNameCount.get(candidate.name) ?? 0) + 1);
  for (const candidate of nested) {
    const clashes = owners.has(`/${candidate.name}`) || (nestedNameCount.get(candidate.name) ?? 0) > 1;
    const prefixed = candidate.nestedIn ? `/${candidate.nestedIn}:${candidate.dirName ?? candidate.name}` : undefined;
    claim(candidate, clashes && prefixed ? prefixed : `/${candidate.name}`);
  }
  // Command files lose to any skill with the same name.
  for (const candidate of ofSources('personal-command', 'project-command')) claim(candidate, `/${candidate.name}`);
  // Plugins are namespaced; inside one plugin, a skill wins over a command.
  for (const candidate of ofSources('plugin-skill', 'plugin-command')) claim(candidate, `/${candidate.plugin}:${candidate.name}`);
  for (const candidate of ofSources('synced-skill')) claim(candidate, `/${SYNCED_SKILL_PREFIX}:${candidate.name}`);

  // Second names (a skill's folder, a synced skill's short name) only while nothing else has them.
  for (const { entry, candidate } of built) {
    if (entry.shadowedBy || !entry.userInvocable) continue;
    for (const alias of aliasesOf(candidate)) {
      if (alias === entry.command || owners.has(alias)) continue;
      owners.set(alias, entry);
      entry.aliases.push(alias);
    }
  }

  for (const { entry } of built) {
    const bareName = entry.command.slice(1);
    if (YOUR_SOURCES.has(entry.source) && RESERVED_COMMAND_NAMES.includes(bareName)) {
      entry.issues.push({
        severity: 'warning',
        code: 'command-reserved',
        message: `Claude Code reserves /${bareName} where its bundled /ship is available, and then doesn't load yours.`,
      });
    }
  }

  const entries = built.map(({ entry }) => entry).sort(displayOrder);
  return { commands: entries.filter((entry) => entry.userInvocable), claudeOnly: entries.filter((entry) => !entry.userInvocable) };
}

function displayOrder(first: SlashCommand, second: SlashCommand): number {
  return (
    sourceGroupRank(first) - sourceGroupRank(second) ||
    (first.plugin ?? '').localeCompare(second.plugin ?? '') ||
    first.command.localeCompare(second.command)
  );
}

/** Plugin skills and commands share one group per plugin, so they sort together. */
function sourceGroupRank(command: SlashCommand): number {
  return command.source === 'plugin-command' ? sourceRank('plugin-skill') : sourceRank(command.source);
}
