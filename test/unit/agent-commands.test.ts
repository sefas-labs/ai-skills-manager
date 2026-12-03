import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentCommand, agentSkillCommands, markSameNames } from '../../src/core/agent-commands';
import type { ResolvedLocation, SkillRecord } from '../../src/core/types';

function location(id: string, extra: Partial<ResolvedLocation> = {}): ResolvedLocation {
  return { id, path: `/loc/${id}`, label: id, scope: 'global', readers: ['cursor', 'codex', 'copilot'], readOnly: false, exists: true, skillCount: 1, ignoredEntries: [], ...extra };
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
    visibleTo: ['cursor', 'codex', 'copilot'],
    frontmatter: { name, description: `Does ${name}.` },
    issues: [],
    readOnly: false,
    skillMdBytes: 100,
    skillMdLines: 5,
    ...extra,
  };
}

const locations = [location('user'), location('project', { scope: 'workspace' }), location('cursor-plugin', { namespace: 'kit', readers: ['cursor'] })];

test('agentSkillCommands: Codex mentions skills with $name, Cursor and Copilot type /name', () => {
  const skills = [skill('lint', 'user'), skill('deploy', 'project', { scope: 'workspace' })];
  assert.deepEqual(
    agentSkillCommands('codex', skills, locations).commands.map((entry) => [entry.command, entry.scope]),
    [
      ['$lint', 'user'],
      ['$deploy', 'project'],
    ],
  );
  assert.deepEqual(agentSkillCommands('cursor', skills, locations).commands.map((entry) => entry.command), ['/lint', '/deploy']);
  assert.deepEqual(agentSkillCommands('copilot', skills, locations).commands.map((entry) => entry.command), ['/lint', '/deploy']);
});

test('agentSkillCommands: only the skills the agent loads; plugin skills keep their namespace', () => {
  const skills = [skill('only-codex', 'user', { visibleTo: ['codex'] }), skill('review', 'cursor-plugin', { visibleTo: ['cursor'] })];
  assert.deepEqual(agentSkillCommands('cursor', skills, locations).commands.map((entry) => entry.command), ['/kit:review']);
  assert.deepEqual(agentSkillCommands('copilot', skills, locations).commands, []);
});

test('agentSkillCommands: user-invocable false is not a Copilot slash command; disable-model-invocation is "only you"', () => {
  const skills = [
    skill('background', 'user', { frontmatter: { name: 'background', 'user-invocable': false } }),
    skill('manual', 'user', { frontmatter: { name: 'manual', 'disable-model-invocation': true } }),
  ];
  const copilot = agentSkillCommands('copilot', skills, locations);
  assert.deepEqual(copilot.commands.map((entry) => [entry.command, entry.modelInvocable]), [['/manual', false]]);
  assert.deepEqual(copilot.notTypeable.map((entry) => entry.command), ['/background']);
  // Cursor doesn't document user-invocable, so it stays listed there.
  assert.deepEqual(agentSkillCommands('cursor', skills, locations).commands.map((entry) => entry.command), ['/background', '/manual']);
});

test('agentSkillCommands: only error-level issues are carried over', () => {
  const skills = [
    skill('broken', 'user', {
      issues: [
        { severity: 'error', code: 'skill-file-case', message: 'Wrong case.' },
        { severity: 'warning', code: 'duplicate:cursor', message: 'Seen twice.' },
      ],
    }),
  ];
  assert.deepEqual(agentSkillCommands('cursor', skills, locations).commands[0].issues.map((issue) => issue.code), ['skill-file-case']);
});

test('markSameNames: entries with the same command point at each other; others stay clean', () => {
  const entry = (command: string, file: string): AgentCommand => ({ command, name: command.slice(1), source: 'skill', scope: 'user', modelInvocable: true, file, sameNameAs: [], issues: [] });
  const marked = markSameNames([entry('/lint', '/a/lint'), entry('/lint', '/b/lint.md'), entry('/deploy', '/a/deploy')], (item) => item.file ?? '');
  assert.deepEqual(
    marked.map((item) => [item.file, item.sameNameAs]),
    [
      ['/a/lint', ['/b/lint.md']],
      ['/b/lint.md', ['/a/lint']],
      ['/a/deploy', []],
    ],
  );
});
