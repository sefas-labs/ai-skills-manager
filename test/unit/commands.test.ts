import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import {
  buildSlashCommands,
  CommandCandidate,
  commandNameFor,
  CommandSource,
  invocationFields,
  skillCandidates,
  SlashCommand,
} from '../../src/core/commands';
import type { ResolvedLocation, SkillRecord } from '../../src/core/types';

const CLAUDE = 'claude-code';

function candidate(name: string, source: CommandSource, extra: Partial<CommandCandidate> = {}): CommandCandidate {
  return { name, source, file: `/files/${source}/${name}.md`, userInvocable: true, modelInvocable: true, issues: [], ...extra };
}

/** The entry that actually runs under `command` (not a shadowed one). */
function runs(list: SlashCommand[], command: string): SlashCommand | undefined {
  return list.find((entry) => entry.command === command && !entry.shadowedBy);
}

// ---------- frontmatter ----------

test('invocationFields: defaults, flags as booleans or strings, and a description from the first paragraph', () => {
  assert.deepEqual(invocationFields({}), { description: undefined, argumentHint: undefined, userInvocable: true, modelInvocable: true });
  assert.deepEqual(invocationFields({ description: '  Deploys the app.  ', 'argument-hint': '[env]', 'user-invocable': false, 'disable-model-invocation': true }), {
    description: 'Deploys the app.',
    argumentHint: '[env]',
    userInvocable: false,
    modelInvocable: false,
  });
  const fromStrings = invocationFields({ 'user-invocable': 'false', 'disable-model-invocation': 'true' });
  assert.equal(fromStrings.userInvocable, false);
  assert.equal(fromStrings.modelInvocable, false);
  assert.equal(invocationFields({}, '# Make a component\n\nCreates it.\n').description, 'Make a component');
  const long = invocationFields({}, 'x'.repeat(500)).description ?? '';
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
});

test('commandNameFor: a file in a sub-folder gets a colon-separated name', () => {
  const root = path.join('/repo', '.claude', 'commands');
  assert.equal(commandNameFor(root, path.join(root, 'deploy.md')), 'deploy');
  assert.equal(commandNameFor(root, path.join(root, 'frontend', 'component.md')), 'frontend:component');
  assert.equal(commandNameFor(root, path.join(root, 'a', 'b', 'c.MD')), 'a:b:c');
});

// ---------- names and clashes ----------

test('buildSlashCommands: a personal skill wins over a project skill, and any skill over a command file', () => {
  const { commands } = buildSlashCommands([
    candidate('deploy', 'project-skill'),
    candidate('deploy', 'project-command'),
    candidate('deploy', 'personal-skill'),
    candidate('review', 'project-command'),
  ]);
  assert.equal(runs(commands, '/deploy')?.source, 'personal-skill');
  const losers = commands.filter((entry) => entry.command === '/deploy' && entry.shadowedBy);
  assert.deepEqual(losers.map((entry) => entry.source).sort(), ['project-command', 'project-skill']);
  for (const loser of losers) assert.deepEqual(loser.shadowedBy, { source: 'personal-skill', file: '/files/personal-skill/deploy.md' });
  assert.equal(runs(commands, '/review')?.source, 'project-command');
});

test('buildSlashCommands: a skill named differently from its folder also runs under the folder name while that is free', () => {
  const { commands } = buildSlashCommands([
    candidate('deploy', 'personal-skill', { dirName: 'deploy-staging' }),
    candidate('ship-it', 'project-skill', { dirName: 'release' }),
    candidate('release', 'personal-skill'),
  ]);
  assert.deepEqual(runs(commands, '/deploy')?.aliases, ['/deploy-staging']);
  assert.deepEqual(runs(commands, '/ship-it')?.aliases, [], '/release belongs to another skill');
});

test('buildSlashCommands: nested skills keep their name unless it clashes, then take the sub-folder prefix', () => {
  const { commands } = buildSlashCommands([
    candidate('deploy', 'project-skill'),
    candidate('deploy', 'nested-skill', { nestedIn: 'apps/web' }),
    candidate('lint', 'nested-skill', { nestedIn: 'apps/api' }),
    candidate('test', 'nested-skill', { nestedIn: 'apps/web' }),
    candidate('test', 'nested-skill', { nestedIn: 'apps/api' }),
    candidate('lint', 'project-command'),
  ]);
  assert.equal(runs(commands, '/deploy')?.source, 'project-skill');
  assert.equal(runs(commands, '/apps/web:deploy')?.source, 'nested-skill');
  assert.equal(runs(commands, '/lint')?.source, 'nested-skill', 'the nested skill wins over the command file');
  assert.ok(runs(commands, '/apps/web:test'));
  assert.ok(runs(commands, '/apps/api:test'));
});

test('buildSlashCommands: plugin entries are namespaced, and inside a plugin a skill wins over a command', () => {
  const { commands } = buildSlashCommands([
    candidate('plan', 'personal-skill'),
    candidate('plan', 'plugin-command', { plugin: 'agent-skills' }),
    candidate('plan', 'plugin-skill', { plugin: 'agent-skills' }),
    candidate('build', 'plugin-command', { plugin: 'agent-skills' }),
  ]);
  assert.equal(runs(commands, '/plan')?.source, 'personal-skill');
  assert.equal(runs(commands, '/agent-skills:plan')?.source, 'plugin-skill');
  assert.equal(commands.find((entry) => entry.source === 'plugin-command' && entry.command === '/agent-skills:plan')?.shadowedBy?.source, 'plugin-skill');
  assert.equal(runs(commands, '/agent-skills:build')?.plugin, 'agent-skills');
});

test('buildSlashCommands: synced skills run as /anthropic-skills:<name>, and by their short name while it is free', () => {
  const { commands } = buildSlashCommands([candidate('pdf', 'synced-skill'), candidate('docx', 'synced-skill'), candidate('docx', 'personal-skill')]);
  assert.deepEqual(runs(commands, '/anthropic-skills:pdf')?.aliases, ['/pdf']);
  assert.deepEqual(runs(commands, '/anthropic-skills:docx')?.aliases, []);
  assert.equal(runs(commands, '/docx')?.source, 'personal-skill');
});

test('buildSlashCommands: Claude-only skills stay out of the commands but still take their name', () => {
  const { commands, claudeOnly } = buildSlashCommands([candidate('helper', 'personal-skill', { userInvocable: false }), candidate('helper', 'project-skill')]);
  assert.deepEqual(claudeOnly.map((entry) => [entry.command, entry.source]), [['/helper', 'personal-skill']]);
  assert.deepEqual(commands.map((entry) => [entry.command, entry.shadowedBy?.source]), [['/helper', 'personal-skill']]);
});

test('buildSlashCommands: your skills named ship, ship-local or steward get a warning; plugin ones do not', () => {
  const { commands } = buildSlashCommands([candidate('ship', 'personal-skill'), candidate('steward', 'project-command'), candidate('ship', 'plugin-skill', { plugin: 'tools' })]);
  assert.deepEqual(runs(commands, '/ship')?.issues.map((issue) => issue.code), ['command-reserved']);
  assert.deepEqual(runs(commands, '/steward')?.issues.map((issue) => issue.code), ['command-reserved']);
  assert.deepEqual(runs(commands, '/tools:ship')?.issues, []);
});

test('buildSlashCommands: the list comes out by source, then plugin, then name', () => {
  const { commands } = buildSlashCommands([
    candidate('zeta', 'synced-skill'),
    candidate('b', 'plugin-skill', { plugin: 'beta' }),
    candidate('a', 'plugin-command', { plugin: 'beta' }),
    candidate('z', 'plugin-skill', { plugin: 'alpha' }),
    candidate('notes', 'project-command'),
    candidate('web', 'project-skill'),
    candidate('mine', 'personal-skill'),
  ]);
  assert.deepEqual(
    commands.map((entry) => entry.command),
    ['/mine', '/web', '/notes', '/alpha:z', '/beta:a', '/beta:b', '/anthropic-skills:zeta'],
  );
});

// ---------- skills from the inventory ----------

function location(id: string, extra: Partial<ResolvedLocation> = {}): ResolvedLocation {
  return { id, path: `/loc/${id}`, label: id, scope: 'global', readers: [CLAUDE], readOnly: false, exists: true, skillCount: 1, ignoredEntries: [], ...extra };
}

function skill(name: string, locationId: string, extra: Partial<SkillRecord> = {}): SkillRecord {
  return {
    id: `${locationId}/${name}`,
    name,
    dirName: name,
    description: `Does ${name}.`,
    dir: `/loc/${locationId}/${name}`,
    realDir: `/loc/${locationId}/${name}`,
    isSymlink: false,
    skillFile: `/loc/${locationId}/${name}/SKILL.md`,
    locationId,
    scope: 'global',
    visibleTo: [CLAUDE],
    frontmatter: { name, description: `Does ${name}.` },
    issues: [],
    readOnly: false,
    skillMdBytes: 100,
    skillMdLines: 5,
    ...extra,
  };
}

test('skillCandidates: only the skills Claude Code loads, with the right source for each folder', () => {
  const locations = [
    location('personal'),
    location('project', { scope: 'workspace' }),
    location('parent', { scope: 'workspace', origin: 'parent' }),
    location('nested', { scope: 'workspace', origin: 'nested', appliesTo: 'apps\\web' }),
    location('agents', { readers: ['codex'] }),
  ];
  const skills = [
    skill('mine', 'personal', { frontmatter: { name: 'mine', 'disable-model-invocation': true } }),
    skill('pdf', 'personal', { managed: 'synced', readOnly: true }),
    skill('web', 'project', { scope: 'workspace' }),
    skill('root', 'parent', { scope: 'workspace' }),
    skill('deploy', 'nested', { scope: 'workspace', dirName: 'deploy-web' }),
    skill('codex-only', 'agents', { visibleTo: ['codex'] }),
    skill('broken', 'personal', {
      issues: [
        { severity: 'error', code: 'skill-file-case', message: 'Wrong case.' },
        { severity: 'info', code: 'duplicate', message: 'Same skill elsewhere.' },
      ],
    }),
  ];
  const candidates = skillCandidates(skills, locations, CLAUDE);
  const byName = new Map(candidates.map((entry) => [entry.name, entry]));
  assert.ok(!byName.has('codex-only'));
  assert.equal(byName.get('mine')?.source, 'personal-skill');
  assert.equal(byName.get('mine')?.modelInvocable, false);
  assert.equal(byName.get('pdf')?.source, 'synced-skill');
  assert.equal(byName.get('web')?.source, 'project-skill');
  assert.equal(byName.get('root')?.source, 'project-skill');
  assert.equal(byName.get('deploy')?.source, 'nested-skill');
  assert.equal(byName.get('deploy')?.nestedIn, 'apps/web');
  assert.equal(byName.get('deploy')?.dirName, 'deploy-web');
  assert.equal(byName.get('web')?.dirName, undefined);
  assert.equal(byName.get('web')?.skillId, 'project/web');
  assert.deepEqual(byName.get('broken')?.issues.map((issue) => issue.code), ['skill-file-case']);
});

test('skillCandidates: a skill from a plugin folder runs as /plugin:name, not as a personal skill', () => {
  const locations = [location('personal'), location('plugin-demo', { origin: 'plugin', namespace: 'demo', readOnly: true })];
  const skills = [skill('review', 'plugin-demo', { readOnly: true }), skill('review', 'personal')];
  const candidates = skillCandidates(skills, locations, CLAUDE);
  assert.deepEqual(
    candidates.map((entry) => [entry.name, entry.source, entry.plugin]),
    [
      ['review', 'plugin-skill', 'demo'],
      ['review', 'personal-skill', undefined],
    ],
  );
  const list = buildSlashCommands(candidates.map((entry) => ({ ...entry, userInvocable: true })));
  assert.ok(runs(list.commands, '/review'), 'the personal skill keeps /review');
  assert.ok(runs(list.commands, '/demo:review'), 'the plugin skill is namespaced, so both run');
});
