import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parseFrontmatter } from '../../src/core/frontmatter';
import {
  discoverAgents,
  installAgents,
  installTeamSkill,
  loadTeamTemplates,
  planAgentInstall,
  readAgentTeamsSetting,
  readTeamConfig,
  resolveAgent,
  teamSkillStatus,
  writeTeamConfig,
} from '../../src/core/team';
import { AGENT_COLORS, defaultTeam, parseTeamConfig, serializeTeamConfig } from '../../src/core/team-config';
import { UserError } from '../../src/core/types';
import { validateSkill } from '../../src/core/validate';
import { tempDir } from '../helpers/fsFixture';

const TEMPLATES_DIR = path.resolve(__dirname, '../../../templates/team');
const EXECUTABLE_BITS = 0o111;

function agentFile(name: string, extra = ''): string {
  return `---\nname: ${name}\ndescription: Does ${name} work.\n${extra}---\n\nYou are ${name}.\n`;
}

async function writeFile(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

// ---------- bundled templates ----------

test('templates: the /team skill passes the Agent Skills checks and every file it references exists', async () => {
  const templates = await loadTeamTemplates(TEMPLATES_DIR);
  const paths = templates.skillFiles.map((file) => file.path);
  assert.deepEqual([...paths].sort(), ['SKILL.md', 'agent-team-mode.md', 'default-team.json', 'team-format.md']);

  const skillMd = templates.skillFiles.find((file) => file.path === 'SKILL.md')!.content;
  const parsed = parseFrontmatter(skillMd);
  const issues = validateSkill({ dirName: 'team', frontmatter: parsed.data, hasFrontmatter: parsed.hasFrontmatter, parseError: parsed.error, lineCount: skillMd.split('\n').length });
  assert.deepEqual(issues, []);
  assert.equal(parsed.data['disable-model-invocation'], true);

  for (const match of skillMd.matchAll(/\$\{CLAUDE_SKILL_DIR\}\/([\w.-]+)/g)) {
    assert.ok(paths.includes(match[1]), `SKILL.md references ${match[1]}, which is not in the skill folder`);
  }
});

test('templates: bundled agents are valid subagents and cover every agent of the default team', async () => {
  const templates = await loadTeamTemplates(TEMPLATES_DIR);
  const names = templates.agents.map((agent) => agent.name);
  assert.deepEqual(names, ['architect', 'code-reviewer', 'principal-dev', 'qa-engineer', 'security-reviewer', 'ux-designer']);
  for (const agent of templates.agents) {
    assert.equal(agent.fileName, `${agent.name}.md`, 'file name matches the agent name');
    assert.ok(agent.description.length > 40, `${agent.name} has a real description`);
    assert.ok((AGENT_COLORS as readonly string[]).includes(agent.color ?? ''), `${agent.name} has a valid color`);
    assert.ok(parseFrontmatter(agent.content).body.trim().length > 100, `${agent.name} has a system prompt`);
  }
  for (const role of defaultTeam().roles) assert.ok(names.includes(role.agent), `default role ${role.id} uses bundled agent ${role.agent}`);
  assert.deepEqual(parseTeamConfig(templates.defaultTeamText).config, defaultTeam());
});

test('templates: read-only roles really have no write tools', async () => {
  const templates = await loadTeamTemplates(TEMPLATES_DIR);
  for (const name of ['architect', 'ux-designer', 'code-reviewer', 'security-reviewer']) {
    const agent = templates.agents.find((candidate) => candidate.name === name)!;
    const tools = String(parseFrontmatter(agent.content).data['tools'] ?? '');
    assert.ok(tools, `${name} declares its tools`);
    assert.doesNotMatch(tools, /\b(Edit|Write|NotebookEdit)\b/, `${name} can't edit files`);
  }
});

// ---------- agents on disk ----------

test('discoverAgents reads nested files, uses the name field and reports broken agents', async () => {
  const root = await tempDir();
  const agentsDir = path.join(root, '.claude/agents');
  await writeFile(path.join(agentsDir, 'architect.md'), agentFile('architect', 'model: opus\ncolor: purple\ntools: Read, Grep\n'));
  await writeFile(path.join(agentsDir, 'team/qa-file.md'), agentFile('qa-engineer', 'tools:\n  - Read\n  - Bash\n'));
  await writeFile(path.join(agentsDir, 'plain.md'), '# no frontmatter\n');
  await writeFile(path.join(agentsDir, 'nameless.md'), '---\ndescription: no name\n---\nbody\n');
  await writeFile(path.join(agentsDir, 'one.md'), agentFile('twin'));
  await writeFile(path.join(agentsDir, 'two.md'), agentFile('twin', 'color: magenta\n'));
  await writeFile(path.join(agentsDir, 'notes.txt'), 'ignored');

  const agents = await discoverAgents([{ dir: agentsDir, scope: 'workspace' }, { dir: path.join(root, 'missing'), scope: 'global' }]);
  const byFile = new Map(agents.map((agent) => [path.relative(agentsDir, agent.file), agent]));
  assert.equal(agents.length, 6);

  const architect = byFile.get('architect.md')!;
  assert.deepEqual([architect.name, architect.model, architect.color, architect.tools, architect.issues], ['architect', 'opus', 'purple', 'Read, Grep', []]);
  assert.equal(byFile.get(path.join('team', 'qa-file.md'))!.name, 'qa-engineer', 'identity comes from name, not the file name');
  assert.equal(byFile.get(path.join('team', 'qa-file.md'))!.tools, 'Read, Bash');
  assert.deepEqual(byFile.get('plain.md')!.issues.map((issue) => issue.code), ['agent-frontmatter']);
  assert.deepEqual(byFile.get('nameless.md')!.issues.map((issue) => issue.code), ['agent-name']);
  assert.deepEqual(byFile.get('one.md')!.issues.map((issue) => issue.code), ['agent-duplicate']);
  assert.deepEqual(byFile.get('two.md')!.issues.map((issue) => issue.code).sort(), ['agent-color', 'agent-duplicate']);
});

test('resolveAgent prefers the project agent over the user agent', async () => {
  const project = await tempDir();
  const home = await tempDir();
  await writeFile(path.join(home, '.claude/agents/architect.md'), agentFile('architect', 'model: sonnet\n'));
  await writeFile(path.join(project, '.claude/agents/architect.md'), agentFile('architect', 'model: opus\n'));
  const agents = await discoverAgents([
    { dir: path.join(project, '.claude/agents'), scope: 'workspace' },
    { dir: path.join(home, '.claude/agents'), scope: 'global' },
  ]);
  assert.equal(resolveAgent('architect', agents)?.model, 'opus');
  assert.equal(resolveAgent('nobody', agents), undefined);
});

// ---------- team.json ----------

test('writeTeamConfig creates a new file, then replaces it keeping a backup', async () => {
  const root = await tempDir();
  const backups = path.join(root, 'backups');
  const file = path.join(root, '.claude/team.json');

  assert.deepEqual(await readTeamConfig(file), { exists: false, issues: [] });
  const first = await writeTeamConfig(file, defaultTeam(), backups);
  assert.equal(first.backupFile, undefined);
  assert.equal(await fs.readFile(file, 'utf8'), serializeTeamConfig(defaultTeam()));
  assert.equal((await fs.stat(file)).mode & EXECUTABLE_BITS, 0);

  const changed = defaultTeam();
  changed.roles[0].enabled = false;
  const second = await writeTeamConfig(file, changed, backups);
  assert.ok(second.backupFile);
  assert.equal(await fs.readFile(second.backupFile!, 'utf8'), serializeTeamConfig(defaultTeam()));
  assert.deepEqual((await readTeamConfig(file)).config, changed);
  assert.deepEqual((await fs.readdir(path.dirname(file))).sort(), ['team.json'], 'no temp file left behind');
});

test('writeTeamConfig refuses an invalid team and a symlinked team.json, leaving files untouched', async () => {
  const root = await tempDir();
  const file = path.join(root, '.claude/team.json');
  const invalid = defaultTeam();
  invalid.roles[0].phase = 'nowhere';
  await assert.rejects(writeTeamConfig(file, invalid, path.join(root, 'backups')), (error: unknown) => error instanceof UserError && error.code === 'team-invalid');
  assert.equal((await readTeamConfig(file)).exists, false);

  const target = path.join(root, 'elsewhere.json');
  await fs.writeFile(target, '{}');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.symlink(target, file);
  await assert.rejects(writeTeamConfig(file, defaultTeam(), path.join(root, 'backups')), (error: unknown) => error instanceof UserError && error.code === 'team-symlink');
  assert.equal(await fs.readFile(target, 'utf8'), '{}');
});

test('readTeamConfig reports a broken file instead of guessing', async () => {
  const root = await tempDir();
  const file = path.join(root, 'team.json');
  await fs.writeFile(file, '{"version": 1, "phases": []}');
  const result = await readTeamConfig(file);
  assert.equal(result.exists, true);
  assert.equal(result.config, undefined);
  assert.ok(result.issues.some((issue) => issue.code === 'team-phases'));
});

// ---------- /team skill and agents install ----------

test('installTeamSkill installs, detects local edits and replaces them keeping a backup', async () => {
  const root = await tempDir();
  const skillsDir = path.join(root, '.claude/skills');
  const deps = { backupRoot: path.join(root, 'backups'), stagingRoot: path.join(root, 'staging') };
  const templates = await loadTeamTemplates(TEMPLATES_DIR);

  assert.equal((await teamSkillStatus(skillsDir, templates)).exists, false);
  const first = await installTeamSkill(skillsDir, templates, deps);
  assert.equal(first.targetDir, path.join(skillsDir, 'team'));
  assert.equal(first.backupDir, undefined);
  const status = await teamSkillStatus(skillsDir, templates);
  assert.deepEqual([status.exists, status.matchesBundled], [true, true]);
  for (const file of templates.skillFiles) {
    const installed = path.join(first.targetDir, file.path);
    assert.equal(await fs.readFile(installed, 'utf8'), file.content);
    assert.equal((await fs.stat(installed)).mode & EXECUTABLE_BITS, 0, `${file.path} is not executable`);
  }

  await fs.appendFile(path.join(first.targetDir, 'SKILL.md'), '\nmy local edit\n');
  assert.equal((await teamSkillStatus(skillsDir, templates)).matchesBundled, false);

  const second = await installTeamSkill(skillsDir, templates, deps);
  assert.ok(second.backupDir);
  assert.match(await fs.readFile(path.join(second.backupDir!, 'SKILL.md'), 'utf8'), /my local edit/);
  assert.equal((await teamSkillStatus(skillsDir, templates)).matchesBundled, true);
  assert.deepEqual(await fs.readdir(deps.stagingRoot), [], 'staging is cleaned up');
});

test('installAgents creates missing agents and never touches existing ones', async () => {
  const root = await tempDir();
  const agentsDir = path.join(root, '.claude/agents');
  const templates = await loadTeamTemplates(TEMPLATES_DIR);
  const mine = agentFile('architect', 'model: haiku\n');
  await writeFile(path.join(agentsDir, 'architect.md'), mine);

  const plan = await planAgentInstall(agentsDir, templates, ['architect', 'qa-engineer', 'not-bundled']);
  assert.deepEqual(plan.map((item) => [item.agent.name, item.exists]), [['architect', true], ['qa-engineer', false]]);

  const result = await installAgents(plan);
  assert.deepEqual(result.created.map((file) => path.basename(file)), ['qa-engineer.md']);
  assert.deepEqual(result.kept.map((file) => path.basename(file)), ['architect.md']);
  assert.equal(await fs.readFile(path.join(agentsDir, 'architect.md'), 'utf8'), mine);
  const qa = templates.agents.find((agent) => agent.name === 'qa-engineer')!;
  assert.equal(await fs.readFile(path.join(agentsDir, 'qa-engineer.md'), 'utf8'), qa.content);
});

// ---------- agent teams setting ----------

test('readAgentTeamsSetting follows settings precedence and admits when it cannot tell', async () => {
  const root = await tempDir();
  const local = path.join(root, 'project/.claude/settings.local.json');
  const project = path.join(root, 'project/.claude/settings.json');
  const user = path.join(root, 'home/.claude/settings.json');
  const files = [local, project, user];
  const env = (value: string) => JSON.stringify({ env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: value } });

  assert.deepEqual(await readAgentTeamsSetting(files), { state: 'unset', unreadable: [] });

  await writeFile(user, env('1'));
  assert.deepEqual(await readAgentTeamsSetting(files), { state: 'enabled', source: user, unreadable: [] });

  await writeFile(project, env('0'));
  assert.deepEqual(await readAgentTeamsSetting(files), { state: 'disabled', source: project, unreadable: [] });

  await writeFile(local, '{\n  // a comment makes it JSONC\n  "env": {}\n}');
  assert.deepEqual(await readAgentTeamsSetting(files), { state: 'disabled', source: project, unreadable: [local] });

  await fs.rm(project);
  await fs.rm(user);
  assert.deepEqual(await readAgentTeamsSetting(files), { state: 'unknown', unreadable: [local] });
});
