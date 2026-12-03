import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { discover } from '../../src/core/discovery';
import { executeDedupe, planDedupe } from '../../src/core/dedupe';
import { LockStore } from '../../src/core/lockfile';
import { BUILTIN_PROVIDERS } from '../../src/core/providers';
import type { DiscoveryContext } from '../../src/core/types';
import { skillMd, tempDir, writeSkill } from '../helpers/fsFixture';

async function env() {
  const root = await tempDir();
  const home = path.join(root, 'home');
  const ws = path.join(root, 'project');
  const storage = path.join(root, 'storage');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(ws, { recursive: true });
  const ctx: DiscoveryContext = { homeDir: home, workspaceFolders: [ws], platform: 'linux' };
  const lock = new LockStore(path.join(storage, 'lock.json'));
  await lock.load();
  const scan = () => discover(ctx, BUILTIN_PROVIDERS, { lock });
  const plan = async () => {
    const r = await scan();
    return planDedupe(r.skills, r.locations, 'linux');
  };
  const deps = { lock, backupRoot: path.join(storage, 'backups'), platform: 'linux' as const };
  return { home, ws, scan, plan, deps };
}
const exists = (p: string) => fs.lstat(p).then(() => true, () => false);
const dupes = async (scan: () => ReturnType<typeof discover>) => new Set((await scan()).providers.flatMap((p) => p.duplicateNames));

test('project copy identical to the global one (same agents): project copy goes to backup, global kept', async () => {
  const { home, ws, scan, plan, deps } = await env();
  const g = await writeSkill(path.join(home, '.claude/skills'), 'deploy', skillMd('deploy'), { 'ref.md': 'x' });
  const p = await writeSkill(path.join(ws, '.claude/skills'), 'deploy', skillMd('deploy'), { 'ref.md': 'x', '.DS_Store': 'junk' });
  const pl = await plan();
  assert.equal(pl.actions.length, 1);
  const [a] = pl.actions;
  assert.equal(a.kind, 'remove');
  assert.equal(a.skill.dir, p);
  assert.equal(a.keep.dir, g);
  assert.ok(a.kind === 'remove' && a.leavesRepo);
  const res = await executeDedupe(pl, deps);
  assert.ok(res[0].ok, res[0].error);
  assert.ok(!(await exists(p)));
  assert.ok(await exists(path.join(res[0].backupDir!, 'SKILL.md')));
  assert.ok(await exists(g));
  assert.equal((await dupes(scan)).size, 0);
});

test('.claude/skills vs .agents/skills in the project: the extra copy becomes a relative link, Codex and Claude keep it', async () => {
  const { ws, scan, plan, deps } = await env();
  const c = await writeSkill(path.join(ws, '.claude/skills'), 'lint');
  const a = await writeSkill(path.join(ws, '.agents/skills'), 'lint');
  const pl = await plan();
  assert.equal(pl.actions.length, 1);
  assert.equal(pl.actions[0].kind, 'link');
  assert.equal(pl.actions[0].skill.dir, a);
  const res = await executeDedupe(pl, deps);
  assert.ok(res[0].ok, res[0].error);
  assert.equal(await fs.readlink(a), path.join('..', '..', '.claude', 'skills', 'lint'));
  assert.equal(await fs.realpath(a), c);
  const r = await scan();
  const seen = new Set(r.skills.filter((s) => s.name === 'lint').flatMap((s) => s.visibleTo));
  for (const p of ['claude-code', 'codex', 'cursor', 'copilot']) assert.ok(seen.has(p), p);
  assert.equal((await dupes(scan)).size, 0);
  assert.equal((await plan()).actions.length, 0, 'running it again changes nothing');
});

test('global ~/.agents/skills vs ~/.claude/skills: linked, not removed', async () => {
  const { home, plan, deps } = await env();
  await writeSkill(path.join(home, '.claude/skills'), 'fmt');
  const a = await writeSkill(path.join(home, '.agents/skills'), 'fmt');
  const pl = await plan();
  assert.deepEqual(pl.actions.map((x) => [x.kind, x.skill.dir]), [['link', a]]);
  assert.ok((await executeDedupe(pl, deps))[0].ok);
  assert.ok((await fs.lstat(a)).isSymbolicLink());
});

test('a whole skills folder linked to another is one folder, not duplicates', async () => {
  const { ws, scan, plan } = await env();
  await writeSkill(path.join(ws, '.agents/skills'), 'one');
  await fs.mkdir(path.join(ws, '.claude'), { recursive: true });
  await fs.symlink(path.join('..', '.agents', 'skills'), path.join(ws, '.claude/skills'));
  assert.equal((await dupes(scan)).size, 0);
  const pl = await plan();
  assert.equal(pl.actions.length + pl.skipped.length, 0);
});

test('per-skill links, different content and project-vs-global with different agents are left alone', async () => {
  const { home, ws, plan } = await env();
  // linked: one real folder
  const real = await writeSkill(path.join(ws, '.agents/skills'), 'linked');
  await fs.mkdir(path.join(ws, '.claude/skills'), { recursive: true });
  await fs.symlink(real, path.join(ws, '.claude/skills/linked'));
  // different content
  await writeSkill(path.join(ws, '.claude/skills'), 'diff', skillMd('diff', 'Version A. Use when testing.'));
  await writeSkill(path.join(home, '.claude/skills'), 'diff', skillMd('diff', 'Version B. Use when testing.'));
  // project .agents (Codex reads it) vs global .claude (Codex doesn't): no safe fix
  await writeSkill(path.join(ws, '.agents/skills'), 'cross');
  await writeSkill(path.join(home, '.claude/skills'), 'cross');
  const pl = await plan();
  assert.equal(pl.actions.length, 0);
  const byName = new Map(pl.skipped.map((s) => [s.name, s]));
  assert.ok(!byName.has('linked'));
  assert.match(byName.get('diff')!.reason, /different content/);
  assert.deepEqual(byName.get('cross')!.wouldLose, ['codex']);
});

test('a copy edited after the review is not touched', async () => {
  const { home, ws, plan, deps } = await env();
  await writeSkill(path.join(home, '.claude/skills'), 'deploy');
  const p = await writeSkill(path.join(ws, '.claude/skills'), 'deploy');
  const pl = await plan();
  await fs.appendFile(path.join(p, 'SKILL.md'), '\nlocal edit\n');
  const res = await executeDedupe(pl, deps);
  assert.equal(res[0].ok, false);
  assert.match(res[0].error!, /changed/);
  assert.ok(await exists(path.join(p, 'SKILL.md')));
});

test('executable bit counts as a difference', async () => {
  const { home, ws, plan } = await env();
  await writeSkill(path.join(home, '.claude/skills'), 'run', skillMd('run'), { 'run.sh': 'echo\n' });
  const p = await writeSkill(path.join(ws, '.claude/skills'), 'run', skillMd('run'), { 'run.sh': 'echo\n' });
  await fs.chmod(path.join(p, 'run.sh'), 0o755);
  const pl = await plan();
  assert.equal(pl.actions.length, 0);
  assert.equal(pl.skipped.length, 1);
});
