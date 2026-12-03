import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { GitIgnore } from './gitignore';
import type { LockStore } from './lockfile';
import { pathKey } from './paths';
import { executeTransfer, moveBlocker, planTransfer } from './transfer';
import type { ResolvedLocation, SkillRecord } from './types';

/**
 * "One source of truth" for a project's skills: the real folders move to
 * `.agents/skills` (read by Cursor, Codex and Copilot), and where an agent that
 * doesn't read it loaded the skill before (Claude Code: `.claude/skills`), a relative
 * link is left in the old place. Agents that read both folders see the link and the
 * folder as one skill (same real folder). Skills with a name already used in
 * `.agents/skills`, links, read-only and category/nested skills are left alone.
 * Symbolic links need extra rights on Windows, so links are not created there.
 * A skill git tracks is not moved into a folder git ignores: the link would be committed
 * and the skill itself wouldn't, so everyone else would lose it.
 */
export const UNIFIED_FOLDER = path.join('.agents', 'skills');
const SOURCE_FOLDERS = ['.claude/skills', '.cursor/skills', '.github/skills', '.codex/skills'].map((folder) => path.join(...folder.split('/')));

export interface UnifyMove {
  skill: SkillRecord;
  from: ResolvedLocation;
  targetDir: string;
  /** Leave a link in the old folder for agents that don't read .agents/skills. */
  linkBack: boolean;
  /** Agents that start seeing it because they read .agents/skills. */
  agentsGained: string[];
  /** Ignored by git where it is, not in .agents/skills: it shows up as new files to commit. */
  becomesTracked: boolean;
}

export interface UnifyPlan {
  target: ResolvedLocation;
  moves: UnifyMove[];
  skipped: Array<{ name: string; dir: string; reason: string }>;
}

export interface UnifyResult {
  moved: string[];
  failed: Array<{ name: string; message: string }>;
}

function sourceLocations(workspace: string, locations: ResolvedLocation[]): ResolvedLocation[] {
  const sourcePaths = new Set(SOURCE_FOLDERS.map((folder) => pathKey(path.join(workspace, folder))));
  return locations.filter((location) => sourcePaths.has(pathKey(location.path)) && !location.origin);
}

/** undefined when no agent reads `<workspace>/.agents/skills` (all of them left out of the scan). */
export function planUnify(workspace: string, skills: SkillRecord[], locations: ResolvedLocation[], platform: NodeJS.Platform = process.platform, gitIgnore?: GitIgnore): UnifyPlan | undefined {
  const target = locations.find((location) => pathKey(location.path) === pathKey(path.join(workspace, UNIFIED_FOLDER)));
  if (!target) return undefined;
  const plan: UnifyPlan = { target, moves: [], skipped: [] };
  const inTarget = new Map(skills.filter((skill) => skill.locationId === target.id).map((skill) => [skill.dirName, skill]));
  const sources = sourceLocations(workspace, locations);
  const candidates = skills.filter((skill) => sources.some((location) => location.id === skill.locationId));
  const countByName = new Map<string, number>();
  for (const skill of candidates) countByName.set(skill.dirName, (countByName.get(skill.dirName) ?? 0) + 1);

  for (const skill of candidates) {
    const from = sources.find((location) => location.id === skill.locationId)!;
    const skip = (reason: string) => plan.skipped.push({ name: skill.name, dir: skill.dir, reason });
    if (skill.isSymlink) continue; // Already a link: most likely unified before.
    const blocker = skill.group ? 'It sits in a category folder.' : moveBlocker(skill, from);
    if (blocker) {
      skip(blocker);
      continue;
    }
    const sameName = inTarget.get(skill.dirName);
    // A link in .agents/skills to this very folder (left by "remove duplicates"): one source already.
    if (sameName && pathKey(sameName.realDir) === pathKey(skill.realDir)) continue;
    if (sameName) {
      skip(`.agents/skills already has a "${skill.dirName}": merge them first (Overview → duplicates).`);
      continue;
    }
    if ((countByName.get(skill.dirName) ?? 0) > 1) {
      skip(`More than one project folder has a "${skill.dirName}": merge them first.`);
      continue;
    }
    const targetDir = path.join(target.path, skill.dirName);
    const ignoredThere = gitIgnore?.ignored(targetDir, true);
    const ignoredHere = gitIgnore?.ignored(skill.dir, true);
    if (ignoredThere && !ignoredHere) {
      skip(`git ignores ${UNIFIED_FOLDER} (${ignoredThere.source} line ${ignoredThere.line}: ${ignoredThere.pattern}): the skill would leave the repository and only a link would be committed. Stop ignoring ${UNIFIED_FOLDER} first, or leave it here.`);
      continue;
    }
    const lost = from.readers.filter((agent) => !target.readers.includes(agent));
    const linkBack = lost.length > 0;
    if (linkBack && platform === 'win32') {
      skip('It needs a symbolic link for Claude Code, which Windows only allows with extra rights.');
      continue;
    }
    plan.moves.push({ skill, from, targetDir, linkBack, agentsGained: target.readers.filter((agent) => !from.readers.includes(agent)), becomesTracked: !!ignoredHere && !ignoredThere });
  }
  return plan;
}

/** Moves each skill (copy → original to the backup folder → link back); one failure doesn't stop the others. */
export async function applyUnify(plan: UnifyPlan, allSkills: SkillRecord[], deps: { lock: LockStore; backupRoot: string; stagingRoot: string }): Promise<UnifyResult> {
  const result: UnifyResult = { moved: [], failed: [] };
  for (const move of plan.moves) {
    try {
      const transfer = await planTransfer(move.skill, move.from, plan.target, 'move', allSkills);
      const done = await executeTransfer(transfer, false, deps);
      if (done.warning) throw new Error(done.warning);
      if (move.linkBack) {
        const relativeTarget = path.relative(path.dirname(move.skill.dir), done.targetDir);
        await fs.symlink(relativeTarget, move.skill.dir, 'dir').catch((error: Error) => {
          throw new Error(`Moved to ${UNIFIED_FOLDER}, but the link back could not be created (${error.message}), so ${move.from.label} no longer has it.`);
        });
      }
      result.moved.push(move.skill.name);
    } catch (error) {
      result.failed.push({ name: move.skill.name, message: (error as Error).message });
    }
  }
  return result;
}
