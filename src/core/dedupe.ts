import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { moveDir, timestamp, uninstallSkill } from './installer';
import type { LockStore } from './lockfile';
import { pathKey } from './paths';
import { TRANSFER_LIMITS } from './transfer';
import { ProviderId, ResolvedLocation, SkillRecord, UserError } from './types';

/**
 * "Remove duplicates": the same skill (same name, byte-identical files) found
 * in several folders an agent reads. A copy is only removed when every agent
 * that loads it still loads an identical copy afterwards; when two folders
 * are read by different agents (.claude/skills vs .agents/skills) the extra
 * copy becomes a link to the kept one instead, so nobody loses it. Copies
 * with different content are never touched. Removed folders go to the
 * backup folder, as with uninstall.
 */

/** OS clutter that makes otherwise identical copies look different. */
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

interface Base {
  name: string;
  skill: SkillRecord;
  location: ResolvedLocation;
  keep: SkillRecord;
  /** Content hash both copies had when planned; re-checked before writing. */
  hash: string;
}
export type DedupeAction =
  | (Base & { kind: 'remove'; /** A project copy removed in favour of a global one: teammates lose it if the folder is committed. */ leavesRepo: boolean })
  | (Base & { kind: 'link'; /** What the new link will contain (relative inside one project/home). */ linkTarget: string });

export interface DedupeSkip {
  name: string;
  dirs: string[];
  reason: string;
  /** Agents that would lose the skill, when that is the reason. */
  wouldLose?: ProviderId[];
}

export interface DedupePlan {
  actions: DedupeAction[];
  skipped: DedupeSkip[];
}

/** Hash of a skill folder's files (paths, bytes, exec bit, inner links). Undefined when it is too large to compare. */
export async function hashSkillDir(dir: string): Promise<string | undefined> {
  const h = createHash('sha256');
  let files = 0;
  let bytes = 0;
  const walk = async (d: string, rel: string): Promise<boolean> => {
    const entries = (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (IGNORED_FILES.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) h.update(`L\0${r}\0${await fs.readlink(p)}\0`);
      else if (e.isDirectory()) {
        h.update(`D\0${r}\0`);
        if (!(await walk(p, r))) return false;
      } else if (e.isFile()) {
        const st = await fs.stat(p);
        files++;
        bytes += st.size;
        if (files > TRANSFER_LIMITS.maxFiles || bytes > TRANSFER_LIMITS.maxBytes) return false;
        h.update(`F\0${r}\0${st.mode & 0o111 ? 'x' : '-'}\0${st.size}\0`);
        h.update(await fs.readFile(p));
      } else h.update(`O\0${r}\0`);
    }
    return true;
  };
  return (await walk(dir, '')) ? h.digest('hex') : undefined;
}

const realOf = (s: SkillRecord) => fs.realpath(s.dir).catch(() => undefined);

export async function planDedupe(skills: SkillRecord[], locations: ResolvedLocation[], platform: NodeJS.Platform = process.platform): Promise<DedupePlan> {
  const locById = new Map(locations.map((l) => [l.id, l]));
  const key = (p: string) => pathKey(p, platform);
  type Copy = { s: SkillRecord; loc: ResolvedLocation; real: string; locked: boolean };

  // Parent and nested folders are namespaced or belong to someone else: out of scope.
  const byName = new Map<string, Copy[]>();
  for (const s of skills) {
    const loc = locById.get(s.locationId);
    if (!loc || loc.origin || s.visibleTo.length === 0) continue;
    const real = await realOf(s);
    if (!real) continue; // broken link
    const locked = s.readOnly || loc.readOnly || !!s.managed || s.scope === 'admin' || key(path.dirname(s.dir)) !== key(loc.path);
    const list = byName.get(s.name) ?? [];
    list.push({ s, loc, real, locked });
    byName.set(s.name, list);
  }

  const actions: DedupeAction[] = [];
  const skipped: DedupeSkip[] = [];
  const hashes = new Map<string, string | undefined>();
  const hashOf = async (real: string) => {
    if (!hashes.has(key(real))) hashes.set(key(real), await hashSkillDir(real).catch(() => undefined));
    return hashes.get(key(real));
  };

  for (const [name, all] of byName) {
    // Only copies that some agent sees next to a different real folder are duplicates.
    const copies = all.filter((c) => all.some((o) => key(o.real) !== key(c.real) && o.s.visibleTo.some((p) => c.s.visibleTo.includes(p))));
    if (copies.length < 2) continue;

    const clusters = new Map<string, Copy[]>();
    for (const c of copies) {
      const h = await hashOf(c.real);
      if (!h) {
        skipped.push({ name, dirs: [c.s.dir], reason: 'Too large to compare.' });
        continue;
      }
      clusters.set(h, [...(clusters.get(h) ?? []), c]);
    }
    if (clusters.size > 1) {
      skipped.push({
        name,
        dirs: [...clusters.values()].map((cl) => cl[0].s.dir),
        reason: `${clusters.size} versions with different content. Compare them and keep one by hand.`,
      });
    }

    for (const [hash, cluster] of clusters) {
      if (new Set(cluster.map((c) => key(c.real))).size < 2) continue;
      const rank = (c: Copy) => [
        c.locked ? 0 : 1,
        c.s.scope === 'workspace' ? 1 : 0,
        -c.s.visibleTo.length,
        c.s.visibleTo.includes('claude-code') ? 0 : 1,
        c.s.isSymlink ? 1 : 0,
      ];
      cluster.sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
        return a.s.dir < b.s.dir ? -1 : 1;
      });

      const kept: Copy[] = [];
      // A global copy serves every project; a project copy only its own workspace folder.
      const covers = (k: Copy, c: Copy) => k.s.scope !== 'workspace' || (c.s.scope === 'workspace' && k.loc.workspaceFolder === c.loc.workspaceFolder);
      const sameTree = (k: Copy, c: Copy) => (k.s.scope === 'workspace') === (c.s.scope === 'workspace') && covers(k, c) && covers(c, k);

      for (const c of cluster) {
        if (kept.length === 0 || c.locked || kept.some((k) => key(k.real) === key(c.real))) {
          kept.push(c);
          continue;
        }
        const lost = c.s.visibleTo.filter((p) => !kept.some((k) => covers(k, c) && k.s.visibleTo.includes(p)));
        if (lost.length === 0) {
          const keep = kept.find((k) => covers(k, c))!;
          actions.push({ kind: 'remove', name, skill: c.s, location: c.loc, keep: keep.s, hash, leavesRepo: c.s.scope === 'workspace' && keep.s.scope !== 'workspace' });
          continue;
        }
        const target = kept.find((k) => sameTree(k, c));
        if (target) {
          const parentReal = await fs.realpath(path.dirname(c.s.dir)).catch(() => path.dirname(c.s.dir));
          // Windows junctions need an absolute target; elsewhere a relative link survives moving or cloning the repo.
          const linkTarget = platform === 'win32' ? target.real : path.relative(parentReal, target.real);
          actions.push({ kind: 'link', name, skill: c.s, location: c.loc, keep: target.s, hash, linkTarget });
          kept.push({ ...c, real: target.real });
          continue;
        }
        kept.push(c);
        skipped.push({
          name,
          dirs: [c.s.dir, ...kept.filter((k) => k !== c).map((k) => k.s.dir)],
          reason: 'Removing it would hide the skill from some agents, and the copies are in different trees (project vs global), so a link is not made.',
          wouldLose: lost,
        });
      }
    }
  }
  return { actions, skipped };
}

export interface DedupeOutcome {
  action: DedupeAction;
  ok: boolean;
  error?: string;
  backupDir?: string;
}

/** Applies the plan one copy at a time; a copy that changed since planning is left alone. */
export async function executeDedupe(
  plan: DedupePlan,
  deps: { lock: LockStore; backupRoot: string; platform?: NodeJS.Platform },
): Promise<DedupeOutcome[]> {
  const platform = deps.platform ?? process.platform;
  const out: DedupeOutcome[] = [];
  for (const action of plan.actions) {
    try {
      const { skill } = action;
      const [real, keepReal] = await Promise.all([realOf(skill), realOf(action.keep)]);
      if (!real || !keepReal) throw new UserError('A copy is gone. Refresh and try again.');
      if (pathKey(real, platform) === pathKey(keepReal, platform)) {
        out.push({ action, ok: true });
        continue;
      }
      const [h, hk] = await Promise.all([hashSkillDir(real), hashSkillDir(keepReal)]);
      if (h !== action.hash || hk !== action.hash) throw new UserError('Its files changed since the review; left as is.');

      if (action.kind === 'remove') {
        const r = await uninstallSkill(skill, action.location, { lock: deps.lock, trashRoot: deps.backupRoot });
        out.push({ action, ok: true, backupDir: r.backupDir });
        continue;
      }

      // link: move the copy away, put a link to the kept folder in its place.
      await fs.mkdir(deps.backupRoot, { recursive: true });
      const backup = path.join(deps.backupRoot, `${timestamp()}-duplicate-${path.basename(skill.dir)}`);
      const st = await fs.lstat(skill.dir);
      let oldLink: string | undefined;
      if (st.isSymbolicLink()) {
        oldLink = await fs.readlink(skill.dir);
        await fs.writeFile(backup + '.symlink.txt', oldLink, 'utf8');
        await fs.unlink(skill.dir);
      } else await moveDir(skill.dir, backup);
      try {
        await fs.symlink(action.linkTarget, skill.dir, platform === 'win32' ? 'junction' : 'dir');
        const check = await fs.realpath(skill.dir);
        if (pathKey(check, platform) !== pathKey(keepReal, platform)) throw new Error('the new link does not resolve to the kept copy');
      } catch (e) {
        await fs.rm(skill.dir, { force: true }).catch(() => undefined);
        if (oldLink !== undefined) await fs.symlink(oldLink, skill.dir).catch(() => undefined);
        else await moveDir(backup, skill.dir).catch(() => undefined);
        throw e;
      }
      await deps.lock.remove(skill.dir);
      out.push({ action, ok: true, backupDir: oldLink !== undefined ? backup + '.symlink.txt' : backup });
    } catch (e) {
      out.push({ action, ok: false, error: (e as Error).message });
    }
  }
  return out;
}
