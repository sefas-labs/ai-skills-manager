/* Team tab: a board with one column per phase of the /team workflow and one
 * card per role. Edits stay in a draft until the user saves; the host checks
 * the draft again and asks for confirmation before writing team.json. */
import {
  BUILTIN_PHASES,
  cloneTeam,
  LEAD_FALLBACK,
  MAX_FIX_LOOPS_LIMIT,
  phaseCoverage,
  ROLE_MODELS,
  RoleModel,
  SKIP_FALLBACK,
  TEAM_ID_RE,
  TeamConfig,
  TeamMode,
  TeamPhase,
  TeamRole,
  validateTeamConfig,
} from '../core/team-config';
import type { Issue } from '../core/types';
import type { TeamScope, ViewAgent, ViewTeamFile, ViewTeamState, WebviewToHost } from '../shared/protocol';
import { button, chip, h } from './dom';
import { issueList } from './skillDetail';

export interface TeamTabHost {
  send(message: WebviewToHost): void;
  render(): void;
  busy: ReadonlySet<string>;
}

const AGENT_DATALIST_ID = 'team-agent-suggestions';
const SKILL_DATALIST_ID = 'team-skill-suggestions';
const SCOPE_LABEL: Record<TeamScope, string> = { workspace: 'This workspace', global: 'Global (all projects)' };
const MODE_LABEL: Record<TeamMode, string> = { subagents: 'Subagents', 'agent-team': 'Agent team (experimental)' };

interface RoleForm {
  phase: string;
  id: string;
  agent: string;
}

interface PhaseForm {
  id: string;
  title: string;
  after: string;
  instructions: string;
}

const team = {
  state: null as ViewTeamState | null,
  requested: false,
  draft: null as TeamConfig | null,
  scope: null as TeamScope | null,
  dirty: false,
  roleForm: null as RoleForm | null,
  phaseForm: null as PhaseForm | null,
  /** Built-in phases whose optional instructions box the user opened. */
  instructionsOpen: new Set<string>(),
  agentsToInstall: new Set<string>(),
};

// ---------- messages from the host ----------

export function onTeamState(state: ViewTeamState): void {
  team.state = state;
  team.requested = false;
  const availableScopes = state.files.map((file) => file.scope);
  if (!team.scope || !availableScopes.includes(team.scope)) {
    team.scope = state.effective !== 'default' ? state.effective : 'global';
  }
  if (!team.dirty || !team.draft) loadDraft();
}

export function onTeamSaved(): void {
  team.dirty = false;
}

/** Ask the host for fresh data (agents or skills may have changed on disk). */
export function refreshTeam(host: TeamTabHost): void {
  if (team.requested) return;
  team.requested = true;
  host.send({ type: 'getTeam' });
}

function loadDraft(): void {
  const file = currentFile();
  team.draft = cloneTeam(file?.config ?? team.state!.defaultConfig);
  team.dirty = false;
  team.roleForm = null;
  team.phaseForm = null;
  team.instructionsOpen.clear();
}

function currentFile(): ViewTeamFile | undefined {
  return team.state?.files.find((file) => file.scope === team.scope);
}

/** Applies an edit to the draft. Re-renders unless the edit comes from typing in a field. */
function edit(host: TeamTabHost, change: (draft: TeamConfig) => void, rerender = true): void {
  if (!team.draft) return;
  change(team.draft);
  const firstChange = !team.dirty;
  team.dirty = true;
  // The first change must re-render so Save and Discard become available.
  if (rerender || firstChange) host.render();
}

// ---------- view ----------

export function teamView(host: TeamTabHost): Node {
  if (!team.state || !team.draft) {
    refreshTeam(host);
    return h('div', { class: 'empty' }, h('p', null, 'Loading the team…'));
  }
  const state = team.state;
  const draft = team.draft;
  const validation = validateTeamConfig(draft);
  return h(
    'div',
    { class: 'team' },
    datalists(state, draft),
    toolbar(host, state, validation.issues),
    fileNotice(),
    validation.issues.length ? h('section', { class: 'panel' }, h('h2', null, 'Check before saving'), issueList(validation.issues)) : null,
    flowLine(draft),
    h('div', { class: 'board', role: 'list', 'aria-label': 'Workflow phases' }, draft.phases.map((phase) => phaseColumn(host, state, draft, phase))),
    phaseAdder(host, draft),
    setupPanel(host, state),
  );
}

function datalists(state: ViewTeamState, draft: TeamConfig): Node[] {
  const agentNames = new Set<string>([...state.bundledAgents.map((agent) => agent.name), ...state.agents.map((agent) => agent.name), ...draft.roles.map((role) => role.agent).filter(Boolean)]);
  return [
    h('datalist', { id: AGENT_DATALIST_ID }, [...agentNames].sort().map((name) => h('option', { value: name }))),
    h('datalist', { id: SKILL_DATALIST_ID }, state.skillSuggestions.map((name) => h('option', { value: name }))),
  ];
}

function toolbar(host: TeamTabHost, state: ViewTeamState, issues: Issue[]): Node {
  const draft = team.draft!;
  const file = currentFile();
  const hasErrors = issues.some((issue) => issue.severity === 'error');
  const saving = host.busy.has('saveTeam');
  const writable = file?.writable ?? false;
  let saveTitle = `Write ${file?.displayPath ?? 'team.json'}`;
  if (!writable) saveTitle = file?.readOnlyReason ?? 'This location is read-only';
  else if (hasErrors) saveTitle = 'Fix the errors listed below first';

  const scopeButtons = state.files.map((candidate) =>
    h(
      'button',
      {
        type: 'button',
        class: candidate.scope === team.scope ? 'seg active' : 'seg',
        'aria-pressed': candidate.scope === team.scope ? 'true' : 'false',
        disabled: team.dirty && candidate.scope !== team.scope,
        title: team.dirty ? 'Save or discard your changes first' : candidate.displayPath + (candidate.exists ? '' : ' (not created yet)'),
        onClick: () => {
          team.scope = candidate.scope;
          loadDraft();
          host.render();
        },
      },
      SCOPE_LABEL[candidate.scope],
    ),
  );
  const modeButtons = (Object.keys(MODE_LABEL) as TeamMode[]).map((mode) =>
    h(
      'button',
      {
        type: 'button',
        class: draft.mode === mode ? 'seg active' : 'seg',
        'aria-pressed': draft.mode === mode ? 'true' : 'false',
        title: mode === 'agent-team' ? 'Each role is a teammate you can watch and talk to. Needs agent teams enabled; costs more tokens.' : 'Each role runs as a subagent and reports back to the lead.',
        onClick: () => edit(host, (target) => {
          target.mode = mode;
        }),
      },
      MODE_LABEL[mode],
    ),
  );
  const loopOptions = Array.from({ length: MAX_FIX_LOOPS_LIMIT + 1 }, (_unused, count) => h('option', { value: String(count), selected: count === draft.maxFixLoops ? true : undefined }, String(count)));

  return h(
    'section',
    { class: 'panel team-head' },
    h('div', { class: 'team-title' }, h('h2', null, 'Your team for /team'), h('p', { class: 'muted small' }, 'Who works on each phase. Saved as team.json; the /team skill reads it in Claude Code.')),
    h('div', { class: 'team-bar' }, h('div', { class: 'segmented', role: 'group', 'aria-label': 'Where the team is saved' }, scopeButtons), h('div', { class: 'segmented', role: 'group', 'aria-label': 'How roles run' }, modeButtons), h(
      'label',
      { class: 'select small' },
      'Fix loops ',
      h(
        'select',
        {
          id: 'team-fix-loops',
          'aria-label': 'Test and fix rounds before asking you',
          title: 'Test → fix → test rounds before the lead asks you',
          onChange: (event: Event) => edit(host, (target) => {
            target.maxFixLoops = Number((event.target as HTMLSelectElement).value);
          }),
        },
        loopOptions,
      ),
    )),
    h(
      'div',
      { class: 'inline' },
      button(saving ? 'Saving…' : 'Save team…', () => host.send({ type: 'saveTeam', scope: team.scope!, config: draft }), { kind: 'primary', disabled: !team.dirty || hasErrors || !writable || saving, title: saveTitle }),
      team.dirty ? button('Discard changes', () => {
        loadDraft();
        host.render();
      }) : null,
      button('Reset to default team', () => edit(host, (target) => {
        Object.assign(target, cloneTeam(state.defaultConfig));
      }), { kind: 'link', title: 'Replace the board with the default team (nothing is written until you save)' }),
      file?.exists ? button('Open team.json', () => host.send({ type: 'openTeamConfig', scope: team.scope! }), { kind: 'link' }) : null,
      team.dirty ? h('span', { class: 'small warn-text' }, '● Unsaved changes') : null,
    ),
  );
}

function fileNotice(): Node | null {
  const state = team.state!;
  const file = currentFile();
  if (!file) return null;
  const lines: Node[] = [];
  if (file.exists && !file.config) {
    lines.push(h('div', { class: 'banner error small' }, `${file.displayPath} has errors, so the board shows the default team. Saving replaces the file; the current one is kept as a backup.`), issueList(file.issues));
  }
  if (state.effective === 'default') {
    lines.push(h('p', { class: 'small muted' }, 'No team.json yet: /team runs with the default team shown here. Save to make it yours.'));
  } else if (state.effective === file.scope) {
    lines.push(h('p', { class: 'small ok' }, `✓ /team uses this team here (${file.displayPath}).`));
  } else if (file.scope === 'global') {
    lines.push(h('p', { class: 'small muted' }, `This workspace has its own team.json, so /team uses that one here. The global team applies to projects without one.`));
  } else {
    lines.push(h('p', { class: 'small muted' }, `/team uses the global team here until you save one for this workspace.`));
  }
  return h('div', null, lines);
}

function flowLine(draft: TeamConfig): Node {
  const steps: Node[] = [];
  draft.phases.forEach((phase, index) => {
    if (index > 0) steps.push(h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'));
    const coverage = phaseCoverage(draft, phase);
    const skipped = coverage.kind === 'fallback' && coverage.fallback === SKIP_FALLBACK;
    const marks = `${phase.gate ? ' ✋' : ''}${phase.id === 'test' && draft.maxFixLoops > 0 ? ' ⟲' : ''}`;
    steps.push(h('span', { class: `step ${skipped ? 'skipped' : ''}`, title: phase.gate ? 'Stops for your approval' : undefined }, phase.title + marks));
  });
  steps.push(h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'), h('span', { class: 'step' }, 'Deliver'));
  return h('div', { class: 'flow', 'aria-label': 'Workflow' }, steps);
}

// ---------- phases ----------

function phaseColumn(host: TeamTabHost, state: ViewTeamState, draft: TeamConfig, phase: TeamPhase): Node {
  const roles = draft.roles.filter((role) => role.phase === phase.id);
  const isCustom = !(BUILTIN_PHASES as readonly string[]).includes(phase.id);
  const coverage = phaseCoverage(draft, phase);
  const fallbackOptions: Array<[string, string]> = [
    [LEAD_FALLBACK, 'the lead'],
    [SKIP_FALLBACK, 'skip the phase'],
    ...draft.roles.filter((role) => role.phase !== phase.id).map((role) => [role.id, `${role.id}${role.enabled ? '' : ' (off)'}`] as [string, string]),
  ];
  return h(
    'section',
    { class: 'phase', role: 'listitem', 'aria-label': `Phase ${phase.title}` },
    h(
      'div',
      { class: 'phase-head' },
      h('h3', null, phase.title),
      isCustom ? chip('custom', 'subtle') : null,
      h(
        'label',
        { class: 'gate small', title: 'Stop for your approval after this phase' },
        h('input', {
          type: 'checkbox',
          checked: phase.gate,
          onChange: (event: Event) => edit(host, () => {
            phase.gate = (event.target as HTMLInputElement).checked;
          }),
        }),
        ' ✋ approve',
      ),
    ),
    coverage.kind === 'fallback' ? h('p', { class: 'small muted' }, coverageText(phase, coverage.fallback)) : null,
    roles.map((role) => roleCard(host, state, draft, role)),
    roleAdder(host, draft, phase),
    h(
      'label',
      { class: 'field small', title: 'Who runs this phase when none of its roles is on' },
      h('span', null, 'If nobody'),
      h(
        'select',
        {
          onChange: (event: Event) => edit(host, () => {
            phase.fallback = (event.target as HTMLSelectElement).value;
          }),
        },
        fallbackOptions.map(([value, label]) => h('option', { value, selected: value === phase.fallback ? true : undefined }, label)),
      ),
    ),
    isCustom || phase.instructions || team.instructionsOpen.has(phase.id)
      ? h(
          'label',
          { class: 'field stacked small' },
          h('span', null, isCustom ? 'Instructions (the job)' : 'Extra instructions'),
          h('textarea', {
            id: `team-phase-${phase.id}-instructions`,
            rows: 3,
            value: phase.instructions ?? '',
            onInput: (event: Event) => edit(host, () => {
              phase.instructions = (event.target as HTMLTextAreaElement).value;
            }, false),
            onChange: () => host.render(),
          }),
        )
      : button('+ Extra instructions', () => {
          team.instructionsOpen.add(phase.id);
          host.render();
        }, { kind: 'link' }),
    isCustom && roles.length === 0 && phase.id !== draft.phases[0]?.id
      ? button('Remove phase', () => edit(host, (target) => {
          target.phases = target.phases.filter((candidate) => candidate.id !== phase.id);
        }), { kind: 'link' })
      : null,
  );
}

function coverageText(phase: TeamPhase, fallback: string): string {
  if (fallback === SKIP_FALLBACK) return 'Nobody on this phase: it is skipped.';
  if (fallback === LEAD_FALLBACK) return phase.id === 'brief' ? 'The lead writes the brief (with prompt-improver if you have it).' : 'Nobody on this phase: the lead does it.';
  return `Nobody on this phase: ${fallback} covers it.`;
}

function roleAdder(host: TeamTabHost, draft: TeamConfig, phase: TeamPhase): Node {
  const form = team.roleForm;
  if (!form || form.phase !== phase.id) {
    return button('+ Add role', () => {
      team.roleForm = { phase: phase.id, id: '', agent: '' };
      host.render();
    }, { kind: 'link' });
  }
  const idTaken = draft.roles.some((role) => role.id === form.id);
  const idValid = TEAM_ID_RE.test(form.id) && form.id !== LEAD_FALLBACK && form.id !== SKIP_FALLBACK;
  const canAdd = idValid && !idTaken && form.agent.trim() !== '';
  const addRole = () => {
    if (!canAdd) return;
    team.roleForm = null;
    edit(host, (target) => {
      target.roles.push({ id: form.id, title: form.id.replace(/-/g, ' '), phase: phase.id, enabled: true, agent: form.agent.trim() });
    });
  };
  return h(
    'div',
    { class: 'role new' },
    h('label', { class: 'field small' }, h('span', null, 'Role id'), h('input', {
      type: 'text',
      id: `team-new-role-${phase.id}-id`,
      placeholder: 'frontend-dev',
      value: form.id,
      onInput: (event: Event) => {
        form.id = (event.target as HTMLInputElement).value.trim();
      },
      onChange: () => host.render(),
    })),
    h('label', { class: 'field small' }, h('span', null, 'Agent'), h('input', {
      type: 'text',
      id: `team-new-role-${phase.id}-agent`,
      list: AGENT_DATALIST_ID,
      placeholder: 'agent name or plugin:agent',
      value: form.agent,
      onInput: (event: Event) => {
        form.agent = (event.target as HTMLInputElement).value;
      },
      onChange: () => host.render(),
    })),
    form.id && !idValid ? h('p', { class: 'small err-text' }, 'Use lowercase letters, digits and single hyphens.') : null,
    idTaken ? h('p', { class: 'small err-text' }, 'Another role already has this id.') : null,
    h('div', { class: 'inline' }, button('Add', addRole, { kind: 'primary', disabled: !canAdd }), button('Cancel', () => {
      team.roleForm = null;
      host.render();
    })),
  );
}

function phaseAdder(host: TeamTabHost, draft: TeamConfig): Node {
  const form = team.phaseForm;
  if (!form) {
    return h('div', { class: 'inline' }, button('+ Add a phase', () => {
      team.phaseForm = { id: '', title: '', after: draft.phases[draft.phases.length - 1]?.id ?? '', instructions: '' };
      host.render();
    }, { kind: 'link', title: 'A custom step in your workflow, for example docs or a release check' }));
  }
  const idValid = TEAM_ID_RE.test(form.id);
  const idTaken = draft.phases.some((phase) => phase.id === form.id);
  const canAdd = idValid && !idTaken && form.instructions.trim() !== '';
  const addPhase = () => {
    if (!canAdd) return;
    team.phaseForm = null;
    edit(host, (target) => {
      const afterIndex = target.phases.findIndex((phase) => phase.id === form.after);
      const insertAt = afterIndex >= 0 ? afterIndex + 1 : target.phases.length;
      const phase: TeamPhase = { id: form.id, title: form.title.trim() || form.id, gate: false, fallback: LEAD_FALLBACK, instructions: form.instructions.trim() };
      target.phases.splice(insertAt, 0, phase);
    });
  };
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, 'Add a phase'),
    h('div', { class: 'phase-form' },
      h('label', { class: 'field small' }, h('span', null, 'Id'), h('input', { type: 'text', id: 'team-new-phase-id', placeholder: 'docs', value: form.id, onInput: (event: Event) => {
        form.id = (event.target as HTMLInputElement).value.trim();
      }, onChange: () => host.render() })),
      h('label', { class: 'field small' }, h('span', null, 'Title'), h('input', { type: 'text', id: 'team-new-phase-title', placeholder: 'Docs', value: form.title, onInput: (event: Event) => {
        form.title = (event.target as HTMLInputElement).value;
      } })),
      h('label', { class: 'field small' }, h('span', null, 'After'), h('select', { onChange: (event: Event) => {
        form.after = (event.target as HTMLSelectElement).value;
      } }, draft.phases.map((phase) => h('option', { value: phase.id, selected: phase.id === form.after ? true : undefined }, phase.title)))),
      h('label', { class: 'field stacked small' }, h('span', null, 'Instructions (what the phase’s roles do)'), h('textarea', { id: 'team-new-phase-instructions', rows: 3, value: form.instructions, onInput: (event: Event) => {
        form.instructions = (event.target as HTMLTextAreaElement).value;
      }, onChange: () => host.render() })),
    ),
    form.id && !idValid ? h('p', { class: 'small err-text' }, 'Use lowercase letters, digits and single hyphens.') : null,
    idTaken ? h('p', { class: 'small err-text' }, 'Another phase already has this id.') : null,
    h('div', { class: 'inline' }, button('Add phase', addPhase, { kind: 'primary', disabled: !canAdd }), button('Cancel', () => {
      team.phaseForm = null;
      host.render();
    })),
  );
}

// ---------- roles ----------

type AgentStatus =
  | { kind: 'found'; agent: ViewAgent }
  | { kind: 'plugin' }
  | { kind: 'bundled'; color?: string }
  | { kind: 'missing' }
  | { kind: 'empty' };

function agentStatus(state: ViewTeamState, agentName: string): AgentStatus {
  if (!agentName) return { kind: 'empty' };
  if (agentName.includes(':')) return { kind: 'plugin' };
  // Claude Code uses the project's agent before the user's.
  const found = state.agents.find((agent) => agent.name === agentName && agent.scope === 'workspace') ?? state.agents.find((agent) => agent.name === agentName && agent.scope === 'global');
  if (found) return { kind: 'found', agent: found };
  const bundled = state.bundledAgents.find((agent) => agent.name === agentName);
  if (bundled) return { kind: 'bundled', color: bundled.color };
  return { kind: 'missing' };
}

function colorOf(status: AgentStatus): string {
  if (status.kind === 'found') return status.agent.color ?? 'none';
  if (status.kind === 'bundled') return status.color ?? 'none';
  return 'none';
}

function roleCard(host: TeamTabHost, state: ViewTeamState, draft: TeamConfig, role: TeamRole): Node {
  const status = agentStatus(state, role.agent);
  const fieldId = (name: string) => `team-role-${role.id}-${name}`;
  const agentModel = status.kind === 'found' ? status.agent.model : undefined;
  const modelOptions: Array<[string, string]> = [['', `agent default${agentModel ? ` (${agentModel})` : ''}`], ...ROLE_MODELS.map((model) => [model, model] as [string, string])];
  const display = role.title.charAt(0).toUpperCase() + role.title.slice(1);

  return h(
    'article',
    { class: `role c-${colorOf(status)} ${role.enabled ? '' : 'off'}`, 'aria-label': `Role ${role.id}` },
    h(
      'div',
      { class: 'role-head' },
      h('label', { class: 'switch', title: role.enabled ? 'On: takes part in /team' : 'Off: kept in the file, left out of the team' }, h('input', {
        type: 'checkbox',
        checked: role.enabled,
        'aria-label': `${role.id} takes part`,
        onChange: (event: Event) => edit(host, () => {
          role.enabled = (event.target as HTMLInputElement).checked;
        }),
      })),
      h('span', { class: 'name' }, display),
      h('button', {
        type: 'button',
        class: 'btn icon small',
        title: `Remove ${role.id} from the team`,
        'aria-label': `Remove ${role.id}`,
        onClick: () => edit(host, (target) => {
          target.roles = target.roles.filter((candidate) => candidate.id !== role.id);
        }),
      }, '✕'),
    ),
    h('div', { class: 'role-id small muted mono', title: 'Role id: also the teammate name in agent-team mode' }, `id: ${role.id}`),
    textField(host, fieldId('title'), 'Title', role.title, 'how the role is called in its prompt', (value) => {
      role.title = value;
    }),
    textField(host, fieldId('agent'), 'Agent', role.agent, 'agent name or plugin:agent', (value) => {
      role.agent = value.trim();
    }, AGENT_DATALIST_ID),
    agentLine(host, status),
    h('label', { class: 'field small' }, h('span', null, 'Model'), h('select', {
      'aria-label': `${role.id} model`,
      onChange: (event: Event) => edit(host, () => {
        const value = (event.target as HTMLSelectElement).value;
        if (value) role.model = value as RoleModel;
        else delete role.model;
      }),
    }, modelOptions.map(([value, label]) => h('option', { value, selected: (role.model ?? '') === value ? true : undefined }, label)))),
    textField(host, fieldId('skills'), 'Skills', (role.skills ?? []).join(', '), 'loaded first, e.g. senior-dev', (value) => {
      const skills = value.split(',').map((skill) => skill.trim()).filter(Boolean);
      if (skills.length) role.skills = skills;
      else delete role.skills;
    }, SKILL_DATALIST_ID),
    h('label', { class: 'field small' }, h('span', null, 'Phase'), h('select', {
      'aria-label': `${role.id} phase`,
      onChange: (event: Event) => edit(host, () => {
        role.phase = (event.target as HTMLSelectElement).value;
      }),
    }, draft.phases.map((phase) => h('option', { value: phase.id, selected: phase.id === role.phase ? true : undefined }, phase.title)))),
  );
}

function textField(host: TeamTabHost, id: string, label: string, value: string, placeholder: string, apply: (value: string) => void, list?: string): Node {
  return h('label', { class: 'field small' }, h('span', null, label), h('input', {
    type: 'text',
    id,
    list,
    value,
    placeholder,
    onInput: (event: Event) => edit(host, () => apply((event.target as HTMLInputElement).value), false),
    onChange: () => host.render(),
  }));
}

function agentLine(host: TeamTabHost, status: AgentStatus): Node | null {
  switch (status.kind) {
    case 'found': {
      const agent = status.agent;
      return h(
        'div',
        { class: 'agent-line small' },
        chip(agent.scope === 'workspace' ? 'workspace agent' : 'global agent', agent.issues.some((issue) => issue.severity === 'error') ? 'warn' : 'subtle', agent.displayFile),
        agent.tools ? h('span', { class: 'muted', title: 'Tools the agent can use' }, agent.tools) : null,
        button('Open', () => host.send({ type: 'openAgent', name: agent.name, scope: agent.scope }), { kind: 'link' }),
      );
    }
    case 'plugin':
      return h('div', { class: 'agent-line small' }, chip('plugin agent', 'subtle', 'Comes from a Claude Code plugin; not checked here'));
    case 'bundled':
      return h('div', { class: 'agent-line small' }, chip('not installed', 'warn'), h('span', { class: 'muted' }, 'install it under Setup below'));
    case 'missing':
      return h('div', { class: 'agent-line small' }, chip('agent not found', 'warn', 'No .claude/agents file with this name. /team will treat the role as off.'));
    default:
      return null;
  }
}

// ---------- setup ----------

function setupPanel(host: TeamTabHost, state: ViewTeamState): Node {
  return h('div', { class: 'cards setup' }, skillCard(host, state), agentsCard(host, state), agentTeamsCard(host, state), runCard());
}

function skillCard(host: TeamTabHost, state: ViewTeamState): Node {
  const installing = host.busy.has('installTeamSkill');
  return h(
    'section',
    { class: 'card' },
    h('h3', null, 'The /team skill'),
    h('ul', { class: 'plain small' }, state.skill.map((skill) => {
      let statusText = '✕ not installed';
      if (skill.exists && skill.matchesBundled) statusText = '✓ installed';
      else if (skill.exists) statusText = '✓ installed, differs from this version';
      const action = skill.exists ? 'Update…' : 'Install…';
      return h(
        'li',
        null,
        h('div', null, h('strong', null, SCOPE_LABEL[skill.scope]), ' · ', h('span', { class: skill.exists ? 'ok' : 'warn-text' }, statusText)),
        h('div', { class: 'mono muted' }, skill.displayPath),
        skill.exists && skill.matchesBundled
          ? null
          : button(action, () => host.send({ type: 'installTeamSkill', scope: skill.scope }), { kind: 'link', disabled: !skill.writable || installing, title: skill.readOnlyReason ?? (skill.exists ? 'Replace it with this version (the current folder is kept as a backup)' : undefined) }),
      );
    })),
    h('p', { class: 'small muted' }, 'If both exist, Claude Code uses the global one: personal skills win over project skills.'),
  );
}

function agentsCard(host: TeamTabHost, state: ViewTeamState): Node {
  const installing = host.busy.has('installTeamAgents');
  const scopes = state.files.map((file) => file.scope);
  const writableScopes = state.files.filter((file) => file.writable).map((file) => file.scope);
  const selected = [...team.agentsToInstall].filter((name) => state.bundledAgents.some((agent) => agent.name === name));
  const ownAgents = state.agents.filter((agent) => !state.bundledAgents.some((bundled) => bundled.name === agent.name));
  const agentProblems = state.agents.filter((agent) => agent.issues.length);

  const rows = state.bundledAgents.map((bundled) => {
    const installedIn = scopes.filter((scope) => state.agents.some((agent) => agent.name === bundled.name && agent.scope === scope));
    return h(
      'tr',
      null,
      h('td', null, h('label', { class: 'inline-check' }, h('input', {
        type: 'checkbox',
        checked: team.agentsToInstall.has(bundled.name),
        'aria-label': `Select ${bundled.name}`,
        onChange: (event: Event) => {
          if ((event.target as HTMLInputElement).checked) team.agentsToInstall.add(bundled.name);
          else team.agentsToInstall.delete(bundled.name);
          host.render();
        },
      }), h('span', { class: `dot-color c-${bundled.color ?? 'none'}`, 'aria-hidden': 'true' }, '●'), ' ', bundled.name)),
      h('td', { class: 'small' }, installedIn.length ? installedIn.map((scope) => (scope === 'workspace' ? 'workspace' : 'global')).join(' + ') : h('span', { class: 'warn-text' }, 'not installed')),
    );
  });

  return h(
    'section',
    { class: 'card' },
    h('h3', null, 'Agents'),
    h('p', { class: 'small muted' }, 'The bundled agents play the default roles. Installing never replaces an agent file you already have.'),
    h('table', { class: 'matrix small' }, h('tbody', null, rows)),
    h(
      'div',
      { class: 'inline' },
      writableScopes.map((scope) => {
        const where = scope === 'workspace' ? 'workspace' : 'global';
        const label = selected.length ? `Install ${selected.length} in ${where}…` : `Install in ${where}…`;
        return button(label, () => host.send({ type: 'installTeamAgents', scope, names: selected }), { kind: 'secondary', disabled: !selected.length || installing, title: selected.length ? undefined : 'Tick the agents to install first' });
      }),
    ),
    ownAgents.length ? h('p', { class: 'small muted' }, `Your other agents: ${ownAgents.map((agent) => `${agent.name} (${agent.scope})`).join(', ')}`) : null,
    agentProblems.length
      ? h('div', null, h('p', { class: 'small warn-text' }, 'Agent files with problems:'), h('ul', { class: 'issues small' }, agentProblems.flatMap((agent) => agent.issues.map((issue) => h('li', null, h('span', { class: 'mono' }, `${agent.displayFile}: `), issue.message)))))
      : null,
  );
}

function agentTeamsCard(host: TeamTabHost, state: ViewTeamState): Node {
  const status = state.agentTeams;
  const usesAgentTeams = team.draft?.mode === 'agent-team';
  let statusLine: Node;
  if (status.state === 'enabled') statusLine = h('p', { class: 'small ok' }, `✓ Enabled in ${status.source}`);
  else if (status.state === 'disabled') statusLine = h('p', { class: 'small warn-text' }, `Turned off in ${status.source}`);
  else if (status.state === 'unknown') statusLine = h('p', { class: 'small warn-text' }, `Can't tell: ${status.unreadable.join(', ')} isn't plain JSON.`);
  else statusLine = h('p', { class: 'small muted' }, 'Not enabled in any settings file.');
  return h(
    'section',
    { class: `card ${usesAgentTeams && status.state !== 'enabled' ? 'attention' : ''}` },
    h('div', { class: 'card-head' }, h('h3', null, 'Agent teams (live mode)'), button('Docs ↗', () => host.send({ type: 'openTeamDocs', topic: 'agent-teams' }), { kind: 'link' })),
    statusLine,
    status.unreadable.length && status.state !== 'unknown' ? h('p', { class: 'small muted' }, `Not read (not plain JSON): ${status.unreadable.join(', ')}`) : null,
    h('p', { class: 'small' }, 'Each role becomes a separate Claude session you can watch and talk to. Experimental, and every teammate costs a full session of tokens.'),
    h('p', { class: 'small muted' }, 'Try it for one session: ', h('code', null, 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 claude'), ', then ', h('code', null, '/team --live <request>'), '.'),
    h('p', { class: 'small muted' }, 'To keep it on, add the snippet to ~/.claude/settings.json or .claude/settings.local.json. While it is on, Claude may start a teammate whenever it names a subagent.'),
    h('div', { class: 'inline' }, button('Copy settings snippet', () => host.send({ type: 'copyAgentTeamsSnippet' }), { kind: 'secondary' })),
  );
}

function runCard(): Node {
  return h(
    'section',
    { class: 'card' },
    h('h3', null, 'Run it in Claude Code'),
    h('ul', { class: 'plain small' },
      h('li', null, h('code', null, '/team show'), ' — see the team'),
      h('li', null, h('code', null, '/team <request>'), ' — run the workflow'),
      h('li', null, h('code', null, '/team --live <request>'), ' — run it as an agent team'),
    ),
    h('p', { class: 'small muted' }, 'Each run keeps its hand-off files (brief, design, QA report, review) in .team/ inside the project.'),
  );
}
