import * as path from 'node:path';
import { invocationFields, listMarkdownFiles, readMarkdownInfo } from './commands';
import type { Issue, ResolvedLocation, Scope, SkillRecord } from './types';

/**
 * What you can type in the chat of Cursor, Codex and GitHub Copilot to run a
 * skill or a saved prompt (Claude Code has its own rules in commands.ts).
 * Docs checked 2026-12-03:
 *  - Copilot in VS Code ✅ code.visualstudio.com/docs/copilot/customization/agent-skills
 *    and /prompt-files: skills and prompt files run as `/name`. A skill with
 *    `user-invocable: false` is not a slash command; `disable-model-invocation`
 *    leaves only the slash command. A prompt file's name is its `name` field,
 *    else the file name without `.prompt.md`. Prompt files run only in Local
 *    sessions (removed in Feb 2027; the docs suggest moving them to skills).
 *  - Codex ✅ learn.chatgpt.com/docs/build-skills and /custom-prompts: skills are
 *    mentioned with `$name` (or picked with `/skills`); custom prompts are the
 *    top-level `.md` files of `<CODEX_HOME>/prompts`, run as `/prompts:name`,
 *    and are deprecated in favour of skills.
 *  - Cursor: cursor.com/docs now redirects to docs.grok.com (Agents Window).
 *    ✅ skills run as `/name`, and `disable-model-invocation: true` means only
 *    when you invoke them. ⚠️ Command files (`.cursor/commands`,
 *    `~/.cursor/commands`): the current pages only say `/migrate-to-skills`
 *    converts them, so their folders are the ones Cursor used before (top level).
 * None of the three documents which entry wins when two share a name, so a
 * clash is reported, not resolved.
 */
export type AgentCommandAgent = 'cursor' | 'codex' | 'copilot';
export type AgentCommandSource = 'skill' | 'command-file' | 'prompt-file' | 'custom-prompt';
export type AgentCommandScope = 'project' | 'user' | 'admin';

export interface AgentCommand {
  /** What you type: `/name`, `$name` or `/prompts:name`. */
  command: string;
  name: string;
  source: AgentCommandSource;
  scope: AgentCommandScope;
  description?: string;
  argumentHint?: string;
  /** false: the agent never runs it on its own (`disable-model-invocation`). */
  modelInvocable: boolean;
  /** The agent no longer recommends this format. */
  deprecated?: string;
  file?: string;
  skillId?: string;
  /** Other entries listed under the same command (their files or folders). */
  sameNameAs: string[];
  issues: Issue[];
}

export interface AgentCommandList {
  agent: AgentCommandAgent;
  commands: AgentCommand[];
  /** Skills the agent loads but you can't type (Copilot: `user-invocable: false`). */
  notTypeable: AgentCommand[];
}

/** Folders of command and prompt files for one agent; missing folders are fine. */
export interface AgentCommandFolder {
  dir: string;
  scope: AgentCommandScope;
}

export interface AgentCommandFolders {
  cursorCommands: AgentCommandFolder[];
  copilotPrompts: AgentCommandFolder[];
  codexPrompts: AgentCommandFolder[];
}

export const PROMPT_FILE_SUFFIX = '.prompt.md';
const CODEX_PROMPT_PREFIX = '/prompts:';
const CODEX_SKILL_SIGIL = '$';
const SLASH = '/';
/** Every folder here is read at its top level only (documented for Codex, ⚠️ assumed for the others). */
const TOP_LEVEL_ONLY = { maxDepth: 0, maxFiles: 300 };
const CUSTOM_PROMPTS_DEPRECATED = 'Codex custom prompts are deprecated: move it to a skill.';
const PROMPT_FILE_LOCAL_ONLY = 'Prompt files run only in Local chat sessions, which VS Code removes in Feb 2027: move it to a skill.';
const CURSOR_COMMAND_LEGACY = 'Cursor now suggests skills: /migrate-to-skills converts command files.';

function scopeOf(scope: Scope): AgentCommandScope {
  if (scope === 'workspace') return 'project';
  if (scope === 'admin') return 'admin';
  return 'user';
}

function skillCommandText(agent: AgentCommandAgent, name: string): string {
  return agent === 'codex' ? `${CODEX_SKILL_SIGIL}${name}` : `${SLASH}${name}`;
}

/** The skills `agent` loads, as what you type to run them. */
export function agentSkillCommands(agent: AgentCommandAgent, skills: SkillRecord[], locations: ResolvedLocation[]): AgentCommandList {
  const locationById = new Map(locations.map((location) => [location.id, location]));
  const commands: AgentCommand[] = [];
  const notTypeable: AgentCommand[] = [];
  for (const skill of skills) {
    if (!skill.visibleTo.includes(agent)) continue;
    const fields = invocationFields(skill.frontmatter);
    const location = locationById.get(skill.locationId);
    // Plugin skills are namespaced (`plugin:skill`) the way the agent shows them.
    const name = location?.namespace ? `${location.namespace}:${skill.name}` : skill.name;
    const entry: AgentCommand = {
      command: skillCommandText(agent, name),
      name,
      source: 'skill',
      scope: scopeOf(skill.scope),
      description: skill.description || fields.description,
      argumentHint: fields.argumentHint,
      modelInvocable: fields.modelInvocable,
      file: skill.skillFile || undefined,
      skillId: skill.id,
      sameNameAs: [],
      issues: skill.issues.filter((issue) => issue.severity === 'error'),
    };
    // Only Copilot documents `user-invocable: false` as "not a slash command".
    if (agent === 'copilot' && !fields.userInvocable) notTypeable.push(entry);
    else commands.push(entry);
  }
  return { agent, commands, notTypeable };
}

async function scanFolder(
  folder: AgentCommandFolder,
  matches: (fileName: string) => boolean,
  toEntry: (file: string, info: Awaited<ReturnType<typeof readMarkdownInfo>>) => AgentCommand,
): Promise<AgentCommand[]> {
  const files = (await listMarkdownFiles(folder.dir, TOP_LEVEL_ONLY)).filter((file) => matches(path.basename(file)));
  const entries: AgentCommand[] = [];
  for (const file of files) entries.push(toEntry(file, await readMarkdownInfo(file)));
  return entries;
}

function baseName(file: string, suffix: string): string {
  const fileName = path.basename(file);
  return fileName.slice(0, fileName.length - suffix.length);
}

const isMarkdown = (fileName: string) => fileName.toLowerCase().endsWith('.md');
const isPromptFile = (fileName: string) => fileName.toLowerCase().endsWith(PROMPT_FILE_SUFFIX);

/** Cursor command files (⚠️ legacy folders): `deploy.md` → `/deploy`. */
export async function cursorCommandFiles(folders: AgentCommandFolder[]): Promise<AgentCommand[]> {
  const perFolder = await Promise.all(
    folders.map((folder) =>
      scanFolder(folder, isMarkdown, (file, info) => {
        const name = baseName(file, path.extname(file));
        return { ...info.fields, command: `${SLASH}${name}`, name, source: 'command-file', scope: folder.scope, deprecated: CURSOR_COMMAND_LEGACY, file, sameNameAs: [], issues: info.issues };
      }),
    ),
  );
  return perFolder.flat();
}

/** Copilot prompt files: `name` from the frontmatter, else `review.prompt.md` → `/review`. */
export async function copilotPromptFiles(folders: AgentCommandFolder[]): Promise<AgentCommand[]> {
  const perFolder = await Promise.all(
    folders.map((folder) =>
      scanFolder(folder, isPromptFile, (file, info) => {
        const name = info.name ?? baseName(file, PROMPT_FILE_SUFFIX);
        return { ...info.fields, command: `${SLASH}${name}`, name, source: 'prompt-file', scope: folder.scope, deprecated: PROMPT_FILE_LOCAL_ONLY, file, sameNameAs: [], issues: info.issues };
      }),
    ),
  );
  return perFolder.flat();
}

/** Codex custom prompts: `draftpr.md` → `/prompts:draftpr` (deprecated). */
export async function codexCustomPrompts(folders: AgentCommandFolder[]): Promise<AgentCommand[]> {
  const perFolder = await Promise.all(
    folders.map((folder) =>
      scanFolder(folder, isMarkdown, (file, info) => {
        const name = baseName(file, path.extname(file));
        return { ...info.fields, command: `${CODEX_PROMPT_PREFIX}${name}`, name, source: 'custom-prompt', scope: folder.scope, deprecated: CUSTOM_PROMPTS_DEPRECATED, file, sameNameAs: [], issues: info.issues };
      }),
    ),
  );
  return perFolder.flat();
}

/** Fills `sameNameAs` for entries that share a command. The docs don't say which one runs. */
export function markSameNames(commands: AgentCommand[], describe: (entry: AgentCommand) => string): AgentCommand[] {
  const byCommand = new Map<string, AgentCommand[]>();
  for (const entry of commands) byCommand.set(entry.command, [...(byCommand.get(entry.command) ?? []), entry]);
  return commands.map((entry) => {
    const others = (byCommand.get(entry.command) ?? []).filter((other) => other !== entry);
    return { ...entry, sameNameAs: others.map(describe) };
  });
}

const SOURCE_RANK: Record<AgentCommandSource, number> = { skill: 0, 'command-file': 1, 'prompt-file': 1, 'custom-prompt': 1 };
const SCOPE_RANK: Record<AgentCommandScope, number> = { project: 0, user: 1, admin: 2 };

function byGroupThenName(first: AgentCommand, second: AgentCommand): number {
  return (
    SOURCE_RANK[first.source] - SOURCE_RANK[second.source] ||
    SCOPE_RANK[first.scope] - SCOPE_RANK[second.scope] ||
    first.command.localeCompare(second.command) ||
    (first.file ?? '').localeCompare(second.file ?? '')
  );
}

/** Everything one agent offers: its skills plus its command or prompt files, sorted, with clashes marked. */
export async function buildAgentCommands(
  agent: AgentCommandAgent,
  skills: SkillRecord[],
  locations: ResolvedLocation[],
  folders: AgentCommandFolders,
  describe: (entry: AgentCommand) => string,
): Promise<AgentCommandList> {
  const fromSkills = agentSkillCommands(agent, skills, locations);
  const files = await filesFor(agent, folders);
  const commands = markSameNames([...fromSkills.commands, ...files], describe).sort(byGroupThenName);
  return { agent, commands, notTypeable: fromSkills.notTypeable.sort(byGroupThenName) };
}

function filesFor(agent: AgentCommandAgent, folders: AgentCommandFolders): Promise<AgentCommand[]> {
  switch (agent) {
    case 'cursor':
      return cursorCommandFiles(folders.cursorCommands);
    case 'copilot':
      return copilotPromptFiles(folders.copilotPrompts);
    case 'codex':
      return codexCustomPrompts(folders.codexPrompts);
  }
}
