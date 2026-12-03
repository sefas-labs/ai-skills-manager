import * as fs from 'node:fs/promises';
import { invocationFields } from './commands';
import type { CustomizationItem } from './customizations';
import { parseFrontmatter } from './frontmatter';
import type { ProviderId, SkillRecord } from './types';

/**
 * Rough estimate of what each agent puts in the model's context before you type
 * anything: the list of skills (names and descriptions) plus instruction files and
 * rules that load at launch. Characters / 4 ≈ tokens. A guide, not a measurement.
 * Docs checked 2026-12-03:
 *  - Claude Code ✅ code.claude.com/docs/en/skills: a listing of skill names and
 *    descriptions is in context; `disable-model-invocation: true` keeps the description
 *    out; the listing budget is 1% of the context window and each description +
 *    `when_to_use` is capped at 1,536 characters. /memory: CLAUDE.md files from the
 *    working folder up load at launch; rules without `paths` load at launch, rules with
 *    `paths` only when Claude touches a matching file.
 *  - Codex ✅ learn.chatgpt.com/docs/build-skills: name, description and path of each
 *    skill; the list uses at most 2% of the context window (8,000 characters when
 *    unknown). /agents-md: AGENTS.md files are joined up to 32 KiB (project_doc_max_bytes).
 *  - Copilot ✅ code.visualstudio.com/docs/copilot/customization/agent-skills: reads name and
 *    description to decide; no limit documented. ⚠️ `applyTo: "**"` read as "always".
 *  - Cursor ✅ docs.grok.com/build/agents-window/skills: the agent is shown the available
 *    skills; `disable-model-invocation` = only when you type /name. No limit documented.
 *    ⚠️ `.mdc` rules with `alwaysApply: true` read as "always".
 */
export interface ContextLine {
  label: string;
  path: string;
  chars: number;
}

export interface AgentContextCost {
  agent: ProviderId;
  skillCount: number;
  skillChars: number;
  /** Skills that keep their description out of context (`disable-model-invocation`). */
  skillsLeftOut: number;
  /** Instruction files and rules loaded at launch. */
  alwaysLoaded: ContextLine[];
  /** Rules and nested files that load only for matching files or sub-folders. */
  onDemand: { count: number; chars: number };
  mcpServers: number;
  totalChars: number;
  estimatedTokens: number;
  /** Documented limits, for context. */
  limits: string[];
}

export interface FileFacts {
  bytes: number;
  /** For rules: loaded at launch rather than for matching files only. */
  alwaysLoaded: boolean;
}

export const CHARS_PER_TOKEN = 4;
const CLAUDE_DESCRIPTION_CAP = 1536;
const CODEX_AGENTS_MD_CAP = 32 * 1024;
const FRONTMATTER_READ_BYTES = 16 * 1024;
const LIMITS: Record<string, string[]> = {
  'claude-code': ['Skill list: up to 1% of the model’s context window; each description is cut at 1,536 characters.'],
  codex: ['Skill list: up to 2% of the context window (8,000 characters when unknown).', 'AGENTS.md files: joined up to 32 KiB (project_doc_max_bytes).'],
  cursor: ['No limit documented.'],
  copilot: ['No limit documented.'],
};
/** Agents that document `disable-model-invocation` as "description not given to the model". */
const HONORS_DISABLE_MODEL_INVOCATION = new Set(['claude-code', 'cursor', 'copilot']);

const isNested = (item: CustomizationItem) => !!item.note?.startsWith('Nested');

function skillEntryChars(agent: ProviderId, skill: SkillRecord): number {
  const description = skill.description ?? '';
  const whenToUse = typeof skill.frontmatter['when_to_use'] === 'string' ? (skill.frontmatter['when_to_use'] as string) : '';
  if (agent === 'claude-code') return skill.name.length + Math.min(description.length + whenToUse.length, CLAUDE_DESCRIPTION_CAP);
  if (agent === 'codex') return skill.name.length + description.length + skill.skillFile.length;
  return skill.name.length + description.length;
}

export function estimateContextCost(agents: ProviderId[], skills: SkillRecord[], items: CustomizationItem[], facts: Map<string, FileFacts>): AgentContextCost[] {
  return agents.map((agent) => {
    const visible = skills.filter((skill) => skill.visibleTo.includes(agent));
    const leftOut = visible.filter((skill) => HONORS_DISABLE_MODEL_INVOCATION.has(agent) && !invocationFields(skill.frontmatter).modelInvocable);
    const listed = visible.filter((skill) => !leftOut.includes(skill));
    const skillChars = listed.reduce((sum, skill) => sum + skillEntryChars(agent, skill), 0);

    const mine = items.filter((item) => item.agents.includes(agent));
    const alwaysLoaded: ContextLine[] = [];
    const onDemand = { count: 0, chars: 0 };
    for (const item of mine.filter((candidate) => candidate.kind === 'instructions' || candidate.kind === 'rule')) {
      const fileFacts = facts.get(item.path);
      if (!fileFacts) continue;
      const loadsAtLaunch = item.kind === 'instructions' ? !isNested(item) : fileFacts.alwaysLoaded;
      if (loadsAtLaunch) alwaysLoaded.push({ label: item.title, path: item.path, chars: fileFacts.bytes });
      else {
        onDemand.count++;
        onDemand.chars += fileFacts.bytes;
      }
    }
    let instructionChars = alwaysLoaded.reduce((sum, line) => sum + line.chars, 0);
    if (agent === 'codex') instructionChars = Math.min(instructionChars, CODEX_AGENTS_MD_CAP);
    const mcpServers = mine.filter((item) => item.kind === 'mcp').reduce((sum, item) => sum + (item.servers?.filter((server) => server.enabled).length ?? 0), 0);
    const totalChars = skillChars + instructionChars;
    return {
      agent,
      skillCount: listed.length,
      skillChars,
      skillsLeftOut: leftOut.length,
      alwaysLoaded,
      onDemand,
      mcpServers,
      totalChars,
      estimatedTokens: Math.round(totalChars / CHARS_PER_TOKEN),
      limits: LIMITS[agent] ?? [],
    };
  });
}

/** Whether a rule loads at launch, from its frontmatter (see the docs notes above). */
export function ruleLoadsAlways(rulePath: string, frontmatter: Record<string, unknown>): boolean {
  if (rulePath.endsWith('.mdc')) return frontmatter['alwaysApply'] === true;
  if (rulePath.endsWith('.instructions.md')) return frontmatter['applyTo'] === '**';
  const paths = frontmatter['paths'];
  const hasPaths = Array.isArray(paths) ? paths.length > 0 : typeof paths === 'string' && paths.trim() !== '';
  return !hasPaths;
}

/** Size of each instruction or rule file, and for rules whether they load at launch. */
export async function measureFiles(items: CustomizationItem[]): Promise<Map<string, FileFacts>> {
  const facts = new Map<string, FileFacts>();
  for (const item of items.filter((candidate) => candidate.kind === 'instructions' || candidate.kind === 'rule')) {
    const stat = await fs.stat(item.path).catch(() => null);
    if (!stat?.isFile()) continue;
    let alwaysLoaded = true;
    if (item.kind === 'rule') {
      const head = await readStart(item.path);
      alwaysLoaded = ruleLoadsAlways(item.path, safeFrontmatter(head));
    }
    facts.set(item.path, { bytes: stat.size, alwaysLoaded });
  }
  return facts;
}

function safeFrontmatter(source: string): Record<string, unknown> {
  try {
    return parseFrontmatter(source).data;
  } catch {
    return {};
  }
}

async function readStart(file: string): Promise<string> {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return '';
  try {
    const buffer = Buffer.alloc(FRONTMATTER_READ_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, FRONTMATTER_READ_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}
