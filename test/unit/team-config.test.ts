import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  defaultTeam,
  describeTeam,
  parseTeamConfig,
  phaseCoverage,
  serializeTeamConfig,
  TeamConfig,
  validateTeamConfig,
} from '../../src/core/team-config';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const DEFAULT_TEAM_FILE = path.join(REPO_ROOT, 'templates/team/skill/default-team.json');

function withChanges(change: (config: TeamConfig) => void): TeamConfig {
  const config = defaultTeam();
  change(config);
  return config;
}

function codesOf(result: ReturnType<typeof validateTeamConfig>, severity: 'error' | 'warning'): string[] {
  return result.issues.filter((issue) => issue.severity === severity).map((issue) => issue.code);
}

test('the default team is valid and has no warnings', () => {
  const result = validateTeamConfig(defaultTeam());
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.config, defaultTeam());
});

test('the bundled default-team.json is exactly the default team in code', () => {
  const text = fs.readFileSync(DEFAULT_TEAM_FILE, 'utf8');
  const result = parseTeamConfig(text);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.config, defaultTeam());
});

test('invalid JSON and a wrong version are errors, with no config', () => {
  const notJson = parseTeamConfig('{ "version": 1, ');
  assert.equal(notJson.config, undefined);
  assert.deepEqual(codesOf(notJson, 'error'), ['team-json']);

  const noVersion = validateTeamConfig({ phases: [{ id: 'brief' }] });
  assert.equal(noVersion.config, undefined);
  assert.ok(codesOf(noVersion, 'error').includes('team-version'));
});

test('missing optional fields get their documented defaults', () => {
  const result = validateTeamConfig({
    version: 1,
    phases: [{ id: 'design' }],
    roles: [{ id: 'architect', phase: 'design', agent: 'architect' }],
  });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.config, {
    version: 1,
    mode: 'subagents',
    maxFixLoops: 2,
    phases: [{ id: 'design', title: 'design', gate: false, fallback: 'lead' }],
    roles: [{ id: 'architect', title: 'architect', phase: 'design', enabled: true, agent: 'architect' }],
  });
});

test('roles: unknown phase, duplicate id, reserved id, bad agent and bad model are errors', () => {
  const unknownPhase = validateTeamConfig(withChanges((config) => {
    config.roles[0].phase = 'nowhere';
  }));
  assert.ok(codesOf(unknownPhase, 'error').includes('team-role-phase'));

  const duplicate = validateTeamConfig(withChanges((config) => {
    config.roles[1].id = config.roles[0].id;
  }));
  assert.ok(codesOf(duplicate, 'error').includes('team-role-duplicate'));

  const reserved = validateTeamConfig(withChanges((config) => {
    config.roles[0].id = 'lead';
  }));
  assert.ok(codesOf(reserved, 'error').includes('team-role-reserved'));

  const badAgent = validateTeamConfig(withChanges((config) => {
    config.roles[0].agent = 'not an agent!';
  }));
  assert.ok(codesOf(badAgent, 'error').includes('team-role-agent'));

  const badModel = validateTeamConfig(withChanges((config) => {
    (config.roles[0] as { model?: string }).model = 'gpt-4';
  }));
  assert.ok(codesOf(badModel, 'error').includes('team-role-model'));
});

test('plugin agents, model aliases and skill lists are accepted; duplicate skills are dropped', () => {
  const result = validateTeamConfig(withChanges((config) => {
    config.roles[3].agent = 'agent-skills:test-engineer';
    config.roles[0].model = 'opus';
    config.roles[2].skills = ['senior-dev', 'agent-skills:test-driven-development', 'apps/web:deploy', 'senior-dev'];
  }));
  assert.deepEqual(result.issues, []);
  assert.equal(result.config?.roles[3].agent, 'agent-skills:test-engineer');
  assert.deepEqual(result.config?.roles[2].skills, ['senior-dev', 'agent-skills:test-driven-development', 'apps/web:deploy']);

  const badSkill = validateTeamConfig(withChanges((config) => {
    config.roles[2].skills = ['rm -rf'];
  }));
  assert.ok(codesOf(badSkill, 'error').includes('team-role-skills'));
});

test('fallbacks: unknown is an error, a disabled role is a warning', () => {
  const unknown = validateTeamConfig(withChanges((config) => {
    config.phases[1].fallback = 'ghost';
  }));
  assert.ok(codesOf(unknown, 'error').includes('team-phase-fallback'));

  const disabledFallback = validateTeamConfig(withChanges((config) => {
    const principal = config.roles.find((role) => role.id === 'principal-dev')!;
    principal.enabled = false;
  }));
  assert.ok(disabledFallback.config, 'a warning does not block saving');
  assert.deepEqual(codesOf(disabledFallback, 'warning'), ['team-phase-fallback-off']);
});

test('fix loops must be a whole number from 0 to 5', () => {
  for (const value of [6, -1, 1.5, '2']) {
    const result = validateTeamConfig({ ...defaultTeam(), maxFixLoops: value });
    assert.ok(codesOf(result, 'error').includes('team-fix-loops'), `maxFixLoops ${String(value)}`);
  }
  assert.equal(validateTeamConfig({ ...defaultTeam(), maxFixLoops: 0 }).config?.maxFixLoops, 0);
});

test('a custom phase needs instructions (warning), unknown fields are ignored (warning)', () => {
  const custom = validateTeamConfig(withChanges((config) => {
    config.phases.push({ id: 'docs', title: 'Docs', gate: false, fallback: 'lead' });
  }));
  assert.deepEqual(codesOf(custom, 'warning'), ['team-phase-instructions']);

  const withInstructions = validateTeamConfig(withChanges((config) => {
    config.phases.push({ id: 'docs', title: 'Docs', gate: false, fallback: 'lead', instructions: 'Update the README.' });
  }));
  assert.deepEqual(withInstructions.issues, []);

  const unknownField = validateTeamConfig({ ...defaultTeam(), colour: 'blue' });
  assert.ok(unknownField.config);
  assert.deepEqual(codesOf(unknownField, 'warning'), ['team-unknown-field']);
});

test('serialize → parse is lossless and omits empty optional fields', () => {
  const config = withChanges((team) => {
    team.mode = 'agent-team';
    team.roles[0].model = 'opus';
    team.roles[2].skills = ['senior-dev'];
    team.phases[1].instructions = 'Prefer small modules.';
  });
  const text = serializeTeamConfig(config);
  assert.deepEqual(parseTeamConfig(text).config, config);
  assert.ok(text.endsWith('\n'));
  const reviewer = JSON.parse(text).roles.find((role: { id: string }) => role.id === 'reviewer');
  assert.deepEqual(Object.keys(reviewer), ['id', 'title', 'phase', 'enabled', 'agent']);
});

test('phase coverage: enabled roles, else a usable fallback, else the lead', () => {
  const config = withChanges((team) => {
    team.roles.find((role) => role.id === 'architect')!.enabled = false;
  });
  const design = config.phases.find((phase) => phase.id === 'design')!;
  assert.deepEqual(phaseCoverage(config, design), { kind: 'fallback', fallback: 'principal-dev' });

  config.roles.find((role) => role.id === 'principal-dev')!.enabled = false;
  assert.deepEqual(phaseCoverage(config, design), { kind: 'fallback', fallback: 'lead' });

  const review = config.phases.find((phase) => phase.id === 'review')!;
  const coverage = phaseCoverage(config, review);
  assert.equal(coverage.kind, 'roles');
});

test('describeTeam lists every phase with gates, roles that are off and fallbacks', () => {
  const lines = describeTeam(withChanges((config) => {
    config.roles.find((role) => role.id === 'qa')!.enabled = false;
  }));
  assert.deepEqual(lines, [
    'Mode: subagents · fix loops: 2',
    'Brief ✋: lead (fallback)',
    'Design ✋: architect, ux-designer (off)',
    'Develop: principal-dev',
    'Test: qa (off), lead (fallback)',
    'Review: reviewer, security (off)',
  ]);
});
