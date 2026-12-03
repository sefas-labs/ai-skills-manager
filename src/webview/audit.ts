/* Audit tab: a read-only review of what the agents load (security findings, Claude
 * Code plugins, context estimate), a before/after snapshot with undo, and "one source
 * of truth" for project skills. The host builds everything (src/ui/audit.ts); every
 * change goes through its native modals. Hooks are drawn in the Config tab. */
import type { FindingAction, ViewAuditState, ViewContextCost, ViewFinding, ViewHook, ViewHookFile, ViewPlugin, ViewSnapshotEntry, WebviewToHost } from '../shared/protocol';
import { agentDots } from './agents';
import { button, chip, h, icon, sevIcon, skeleton, type Child } from './dom';

export interface AuditTabHost {
  send(message: WebviewToHost): void;
  busy: Set<string>;
  /** Opens the Skills tab on this skill. */
  showSkill(skillId: string): void;
}

type Sender = Pick<AuditTabHost, 'send'>;

const view = {
  state: null as ViewAuditState | null,
  requested: false,
  /** Finding groups the user opened or closed: kept across re-renders. */
  openGroups: new Map<string, boolean>(),
};

const SEVERITY_LABEL: Record<ViewFinding['severity'], string> = { high: 'High', warning: 'Check', info: 'Info' };
const SUBJECT_LABEL: Record<ViewFinding['subject'], string> = { mcp: 'MCP server', hook: 'hook', skill: 'skill', plugin: 'plugin' };
const ORIGINS: ViewFinding['origin'][] = ['yours', 'plugin', 'provided'];
const ORIGIN_TITLE: Record<ViewFinding['origin'], string> = {
  yours: 'Your setup',
  plugin: 'Plugins you installed',
  provided: 'Built into your agents, synced or set by your organization',
};
const ORIGIN_HINT: Record<ViewFinding['origin'], string> = {
  yours: 'Your own config files and skills, including skills you copied from others.',
  plugin: 'You chose these plugins; their files are theirs. Disable a plugin you don’t need.',
  provided: 'Shipped with Cursor, synced from claude.ai or deployed by your organization. You can’t edit them; only serious problems keep their level here.',
};
const ACTION_LABEL: Record<FindingAction, string> = {
  'open-line': 'Open at the line',
  'show-scripts': 'Show scripts',
  'pin-version': 'Pin version…',
  'copy-disable-plugin': 'Copy disable command',
};
const ACTION_TITLE: Record<FindingAction, string> = {
  'open-line': 'Opens the file as text at that entry; nothing runs',
  'show-scripts': 'Pick a script to read it as text; nothing runs',
  'pin-version': 'Suggests the latest version from the registry, then shows the exact change before saving (with a backup)',
  'copy-disable-plugin': 'Copies “claude plugin disable …” to run in a terminal',
};
const KIND_LABEL: Record<ViewSnapshotEntry['kind'], string> = {
  skill: 'Skill',
  instructions: 'Instructions',
  rule: 'Rule',
  agent: 'Subagent',
  command: 'Command',
  mcp: 'MCP server',
  hook: 'Hook',
  plugin: 'Plugin',
};
const UNDO_LABEL: Record<NonNullable<ViewSnapshotEntry['undo']>, string> = {
  'remove-skill': 'Remove (to backup)',
  'move-file-to-backup': 'Move to backup',
  'remove-mcp-entry': 'Remove entry',
};
const THOUSANDS = new Intl.NumberFormat('en-US');
const CONTEXT_COLUMNS = ['Agent', 'Skills listed', 'Instructions & rules at launch', 'Tokens', 'MCP servers', 'Documented limits'];

// ---------- messages from the host ----------

export function onAuditState(state: ViewAuditState): void {
  view.state = state;
  view.requested = false;
}

/** Ask the host for a fresh review (skills, files or plugins may have changed). */
export function refreshAudit(host: Sender): void {
  if (view.requested) return;
  view.requested = true;
  host.send({ type: 'getAudit' });
}

/** High-severity findings, once loaded: shown next to the tab name. */
export function auditCount(): number | undefined {
  return view.state?.findings.filter((finding) => finding.severity === 'high' && finding.origin !== 'provided').length;
}

// ---------- shared pieces ----------

function openLink(host: Sender, openId: string | undefined, text: string): Node {
  if (!openId) return h('span', { class: 'mono small muted' }, text);
  return h('button', { class: 'linkish mono small', type: 'button', title: 'Open it (as text, nothing runs)', onClick: () => host.send({ type: 'openAuditFile', id: openId }) }, text);
}

function hookLine(hook: ViewHook): Node {
  return h(
    'li',
    { class: 'audit-hook' },
    chip(hook.event, 'subtle'),
    hook.matcher ? chip(hook.matcher, 'subtle', 'Matcher: the tools or files it applies to') : null,
    hook.type !== 'command' ? chip(hook.type, 'subtle') : null,
    h('span', { class: 'mono small' }, hook.command ?? hook.url ?? '—'),
  );
}

function hookFileRow(host: Sender, file: ViewHookFile): Node {
  return h(
    'li',
    { class: 'cfg-item' },
    h(
      'div',
      { class: 'cfg-main' },
      openLink(host, file.id, file.displayPath),
      chip(file.scope, 'subtle'),
      file.note ? h('span', { class: 'small muted' }, file.note) : null,
      h('span', { class: 'cfg-agents' }, agentDots(file.agents)),
    ),
    file.unreadable ? h('p', { class: 'small muted' }, icon('warning'), ' ', file.unreadable) : null,
    h('ul', { class: 'audit-hooks' }, file.hooks.map(hookLine)),
  );
}

/** Hook files with their hooks, for the Config tab. Plugin hooks are listed under their plugin. */
export function hooksPanel(host: Sender, shownAgents: Set<string>): Node {
  const state = view.state;
  let content: Node;
  if (!state) {
    refreshAudit(host);
    content = skeleton(2);
  } else {
    const files = state.hooks.filter((file) => file.scope !== 'plugin' && file.agents.some((agent) => shownAgents.has(agent)));
    content = files.length ? h('ul', { class: 'cfg-list' }, files.map((file) => hookFileRow(host, file))) : h('p', { class: 'muted small' }, 'No hooks in the files these agents read.');
  }
  const total = state?.hooks.filter((file) => file.scope !== 'plugin').reduce((sum, file) => sum + file.hooks.length, 0);
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, icon('zap'), ' Hooks', total ? h('span', { class: 'count' }, String(total)) : null),
    h('p', { class: 'small muted' }, 'Commands an agent runs on its own when something happens (a tool call, a session starting). Listed here, never run. Plugin hooks are in the Audit tab.'),
    content,
  );
}

// ---------- security review ----------

function findingActions(host: AuditTabHost, finding: ViewFinding): Node {
  const actions = finding.actions.map((action) =>
    button(ACTION_LABEL[action], () => host.send({ type: 'findingAction', id: finding.id, action }), { kind: 'secondary', title: ACTION_TITLE[action], disabled: action === 'pin-version' && host.busy.has('edit') }),
  );
  const showSkill = finding.skillId ? button('Show skill', () => host.showSkill(finding.skillId!), { kind: 'link' }) : null;
  const reviewed = button('Mark as reviewed', () => host.send({ type: 'markReviewed', ids: [finding.id] }), { kind: 'link', title: 'Hides it until the file, command or scripts change' });
  return h('div', { class: 'audit-actions' }, actions, showSkill, reviewed);
}

function findingRow(host: AuditTabHost, finding: ViewFinding): Node {
  const lowered = finding.originalSeverity ? chip(`${SEVERITY_LABEL[finding.originalSeverity]} in your own files`, 'subtle', 'Lowered because the agent ships this file') : null;
  return h(
    'li',
    { class: `cfg-item audit-finding sev-row-${finding.severity}` },
    h('div', { class: 'cfg-main' }, sevIcon(finding.severity), h('strong', null, SEVERITY_LABEL[finding.severity]), lowered, chip(SUBJECT_LABEL[finding.subject], 'subtle'), h('strong', null, finding.name)),
    h('div', { class: 'small cfg-desc' }, finding.message),
    finding.evidence ? h('div', { class: 'mono small audit-evidence' }, finding.evidence) : null,
    h('div', { class: 'small audit-advice' }, h('strong', null, 'What to do: '), finding.advice),
    findingActions(host, finding),
    h('div', { class: 'row-foot' }, openLink(host, finding.openId, finding.displayPath), agentDots(finding.agents)),
  );
}

/** A <details> that remembers whether the user opened it. */
function group(key: string, openByDefault: boolean, summary: Child[], ...content: Child[]): HTMLDetailsElement {
  const details = h('details', { class: 'audit-group', open: view.openGroups.get(key) ?? openByDefault }, h('summary', null, summary), content);
  details.addEventListener('toggle', () => view.openGroups.set(key, details.open));
  return details;
}

function countText(findings: ViewFinding[]): string {
  const count = (severity: ViewFinding['severity']) => findings.filter((finding) => finding.severity === severity).length;
  const parts = [count('high') && `${count('high')} high`, count('warning') && `${count('warning')} to check`, count('info') && `${count('info')} info`].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'nothing to point out';
}

function findingsSummary(state: ViewAuditState): Node {
  const inOrigin = (origin: ViewFinding['origin']) => state.findings.filter((finding) => finding.origin === origin);
  const needsYou = state.findings.filter((finding) => finding.origin !== 'provided' && finding.severity !== 'info').length;
  const headline = needsYou
    ? h('p', null, icon('warning'), ' ', h('strong', null, `${needsYou} finding(s) to look at`), ' in your setup and your plugins.')
    : h('p', null, icon('pass'), ' ', h('strong', null, 'Nothing needs your attention'), ' in your setup or your plugins.');
  const rows = ORIGINS.map((origin) => h('li', null, h('strong', null, `${ORIGIN_TITLE[origin]}: `), countText(inOrigin(origin))));
  if (state.reviewed.length) rows.push(h('li', { class: 'muted' }, `Reviewed: ${state.reviewed.length}, hidden while unchanged`));
  return h('div', { class: 'audit-summary' }, headline, h('ul', { class: 'small' }, rows));
}

function originSection(host: AuditTabHost, origin: ViewFinding['origin'], findings: ViewFinding[]): Node | null {
  if (!findings.length) return null;
  const important = findings.filter((finding) => finding.severity !== 'info');
  const info = findings.filter((finding) => finding.severity === 'info');
  const markInfo = button(`Mark these ${info.length} as reviewed`, () => host.send({ type: 'markReviewed', ids: info.map((finding) => finding.id) }), { kind: 'link', title: 'Read them first: they stay hidden until their files change' });
  const infoGroup = info.length ? group(`info-${origin}`, false, [`${info.length} for your information`], h('div', { class: 'audit-group-actions' }, markInfo), h('ul', { class: 'cfg-list' }, info.map((finding) => findingRow(host, finding)))) : null;
  const body = [h('p', { class: 'small muted' }, ORIGIN_HINT[origin]), important.length ? h('ul', { class: 'cfg-list' }, important.map((finding) => findingRow(host, finding))) : null, infoGroup];
  return group(`origin-${origin}`, origin !== 'provided', [h('strong', null, ORIGIN_TITLE[origin]), ` · ${countText(findings)}`], body);
}

function reviewedSection(host: AuditTabHost, reviewed: ViewFinding[]): Node | null {
  if (!reviewed.length) return null;
  const rows = reviewed.map((finding) =>
    h(
      'li',
      { class: 'cfg-item' },
      h('div', { class: 'cfg-main' }, sevIcon(finding.severity), chip(SUBJECT_LABEL[finding.subject], 'subtle'), h('strong', null, finding.name), h('span', { class: 'small muted' }, finding.message), button('Show again', () => host.send({ type: 'unmarkReviewed', fingerprint: finding.fingerprint }), { kind: 'link' })),
    ),
  );
  return group('reviewed', false, [`${reviewed.length} reviewed`], h('p', { class: 'small muted' }, 'They come back on their own when the file, command or scripts change.'), h('ul', { class: 'cfg-list' }, rows));
}

function findingsPanel(host: AuditTabHost, state: ViewAuditState): Node {
  const copyButton = button('Copy as Markdown', () => host.send({ type: 'copyAuditReport' }), { title: 'For an issue, a pull request or a teammate' });
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, icon('shield'), ' Security review', h('span', { class: 'h2-actions' }, copyButton)),
    h('p', { class: 'small muted' }, 'Unpinned packages, download-and-run commands, secrets in commands, plain http and scripts inside skills, across all four agents. Heuristics: a finding means "look at this", not "this is malware".'),
    findingsSummary(state),
    ORIGINS.map((origin) => originSection(host, origin, state.findings.filter((finding) => finding.origin === origin))),
    reviewedSection(host, state.reviewed),
  );
}

// ---------- context ----------

function launchFiles(cost: ViewContextCost): Node {
  if (!cost.alwaysLoaded.length) return h('span', { class: 'small muted' }, 'none');
  const lines = cost.alwaysLoaded.map((line) => h('li', null, h('span', { class: 'mono' }, line.displayPath), ` · ${THOUSANDS.format(line.chars)} chars`));
  return h('details', { class: 'hint' }, h('summary', { class: 'small' }, `${cost.alwaysLoaded.length} file(s)`), h('ul', { class: 'small' }, lines));
}

function contextRow(cost: ViewContextCost): Node {
  const leftOut = cost.skillsLeftOut ? h('span', { class: 'small muted' }, ` (+${cost.skillsLeftOut} only when you type them)`) : null;
  const onDemand = cost.onDemand.count ? h('div', { class: 'small muted' }, `+${cost.onDemand.count} only for matching files or folders`) : null;
  return h(
    'tr',
    null,
    h('td', null, h('strong', null, cost.agentName)),
    h('td', { class: 'num-cell' }, String(cost.skillCount), leftOut),
    h('td', null, launchFiles(cost), onDemand),
    h('td', { class: 'num-cell' }, h('strong', null, `≈ ${THOUSANDS.format(cost.estimatedTokens)}`)),
    h('td', { class: 'num-cell' }, String(cost.mcpServers)),
    h('td', { class: 'small muted' }, cost.limits.join(' ')),
  );
}

function contextPanel(state: ViewAuditState): Node {
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, icon('dashboard'), ' Loaded before you type'),
    h('p', { class: 'small muted' }, 'A rough estimate (4 characters ≈ 1 token) of the skill list and the instruction files each agent loads at the start. MCP tool definitions aren’t counted: that would mean starting the servers.'),
    h(
      'table',
      { class: 'matrix audit-context' },
      h('thead', null, h('tr', null, CONTEXT_COLUMNS.map((title) => h('th', null, title)))),
      h('tbody', null, state.context.map(contextRow)),
    ),
  );
}

// ---------- before / after ----------

function snapshotEntryRow(host: AuditTabHost, entry: ViewSnapshotEntry, mark: 'added' | 'removed'): Node {
  const undo = entry.undo
    ? button(UNDO_LABEL[entry.undo], () => host.send({ type: 'undoSnapshotEntry', key: entry.key }), { kind: 'secondary', disabled: host.busy.has('edit'), title: 'Asks first; keeps a backup' })
    : null;
  const markChip = mark === 'added' ? chip('+ added', 'ok-chip') : chip('− removed', 'subtle');
  return h(
    'li',
    { class: 'cfg-item' },
    h('div', { class: 'cfg-main' }, markChip, chip(KIND_LABEL[entry.kind], 'subtle'), h('strong', null, entry.label), undo),
    entry.detail ? h('div', { class: 'mono small audit-evidence' }, entry.detail) : null,
    h('div', { class: 'row-foot' }, h('span', { class: 'mono small muted' }, entry.displayPath), agentDots(entry.agents)),
  );
}

function changedRow(change: ViewAuditState['snapshot']['changed'][number]): Node {
  return h(
    'li',
    { class: 'cfg-item' },
    h('div', { class: 'cfg-main' }, chip('~ changed', 'warn'), chip(KIND_LABEL[change.now.kind], 'subtle'), h('strong', null, change.now.label)),
    h('div', { class: 'mono small audit-evidence' }, `${change.before.detail ?? '—'}  →  ${change.now.detail ?? '—'}`),
    h('div', { class: 'row-foot' }, h('span', { class: 'mono small muted' }, change.now.displayPath), agentDots(change.now.agents)),
  );
}

function snapshotPanel(host: AuditTabHost, state: ViewAuditState): Node {
  const snapshot = state.snapshot;
  const hasSnapshot = !!snapshot.takenAt;
  const takeButton = button(hasSnapshot ? 'Take a new snapshot' : 'Take snapshot', () => host.send({ type: 'takeSnapshot' }), {
    kind: hasSnapshot ? 'secondary' : 'primary',
    disabled: host.busy.has('snapshot'),
    title: 'Remembers everything the agents load right now (kept in the extension’s storage)',
  });
  const forgetButton = hasSnapshot ? button('Forget', () => host.send({ type: 'clearSnapshot' }), { kind: 'link' }) : null;
  const heading = h('h2', null, icon('history'), ' Before / after', h('span', { class: 'h2-actions' }, takeButton, forgetButton));
  if (!hasSnapshot) {
    return h(
      'section',
      { class: 'panel' },
      heading,
      h('p', { class: 'small' }, 'About to install a plugin, a harness or a setup script? Take a snapshot first. Come back afterwards to see exactly which skills, subagents, commands, rules, MCP servers, hooks and plugins it added, and undo them one by one.'),
    );
  }
  const changeCount = snapshot.added.length + snapshot.removed.length + snapshot.changed.length;
  const summary = changeCount ? `${changeCount} change(s)` : `no changes (${snapshot.current} items)`;
  const rows = [
    ...snapshot.added.map((entry) => snapshotEntryRow(host, entry, 'added')),
    ...snapshot.changed.map(changedRow),
    ...snapshot.removed.map((entry) => snapshotEntryRow(host, entry, 'removed')),
  ];
  return h(
    'section',
    { class: 'panel' },
    heading,
    h('p', { class: 'small muted' }, `Snapshot from ${new Date(snapshot.takenAt!).toLocaleString()} · ${summary}.`),
    rows.length ? h('ul', { class: 'cfg-list' }, rows) : null,
  );
}

// ---------- plugins ----------

function namedList(label: string, names: string[]): Node | null {
  if (!names.length) return null;
  return h('div', { class: 'small' }, h('strong', null, `${label} (${names.length}): `), names.join(', '));
}

function pluginCard(host: AuditTabHost, plugin: ViewPlugin): Node {
  const decidedBy = plugin.decidedBy ? `Set in ${plugin.decidedBy}` : undefined;
  const status = plugin.enabled ? chip('enabled', 'ok-chip', decidedBy) : chip('disabled', 'subtle', decidedBy);
  const hooks = plugin.hooks.length ? h('div', { class: 'small' }, h('strong', null, `Hooks (${plugin.hooks.length}):`), h('ul', { class: 'audit-hooks' }, plugin.hooks.map(hookLine))) : null;
  const sameName = plugin.sameNameServers.length
    ? h('p', { class: 'small' }, icon('warning'), ` Same MCP server name as in your own config: ${plugin.sameNameServers.join(', ')}. Check it doesn’t run twice.`)
    : null;
  return h(
    'div',
    { class: `cfg-mcp ${plugin.enabled ? '' : 'dim'}` },
    h('div', { class: 'cfg-main' }, h('strong', null, plugin.name), plugin.version ? chip(plugin.version, 'subtle') : null, status, openLink(host, plugin.openId, 'plugin.json'), h('span', { class: 'cfg-agents' }, agentDots(['claude-code']))),
    plugin.enabled ? null : h('p', { class: 'small muted' }, 'Disabled: Claude Code loads nothing from it.'),
    namedList('Skills', plugin.skills),
    namedList('Commands', plugin.commands),
    namedList('Subagents', plugin.agents),
    namedList('MCP servers', plugin.mcpServers.map((server) => server.name)),
    namedList('Programs on the Bash PATH', plugin.binFiles),
    hooks,
    sameName,
    plugin.notes.map((note) => h('p', { class: 'small muted' }, icon('info'), ' ', note)),
  );
}

function pluginsPanel(host: AuditTabHost, state: ViewAuditState): Node {
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, icon('extensions'), ' Claude Code plugins', state.plugins.length ? h('span', { class: 'count' }, String(state.plugins.length)) : null),
    h('p', { class: 'small muted' }, 'Everything each installed plugin brings, in one place.'),
    state.plugins.length ? state.plugins.map((plugin) => pluginCard(host, plugin)) : h('p', { class: 'muted small' }, 'No Claude Code plugins installed.'),
  );
}

// ---------- one source of truth ----------

function moveLine(move: NonNullable<ViewAuditState['unify']>['moves'][number]): Node {
  const link = move.linkBack ? ` (a link stays in ${move.from})` : '';
  const gained = move.agentsGained.length ? ` · now also ${move.agentsGained.join(', ')}` : '';
  const tracked = move.becomesTracked ? ' · new files for git (it was ignored where it is)' : '';
  return h('li', { class: 'small' }, h('strong', null, move.name), ` · ${move.from} → .agents/skills${link}${gained}${tracked}`);
}

function unifyPanel(host: AuditTabHost, state: ViewAuditState): Node | null {
  const plan = state.unify;
  if (!plan || (!plan.moves.length && !plan.skipped.length)) return null;
  const moveButton = plan.moves.length ? h('span', { class: 'h2-actions' }, button(`Move ${plan.moves.length}…`, () => host.send({ type: 'unifySkills' }), { kind: 'primary', disabled: host.busy.has('unify') })) : null;
  const skipped = plan.skipped.map((skip) => h('li', { class: 'small muted' }, h('strong', null, skip.name), ` · ${skip.reason}`));
  return h(
    'section',
    { class: 'panel' },
    h('h2', null, icon('repo'), ' One source of truth for project skills', moveButton),
    h('p', { class: 'small muted' }, 'Keep each project skill once, in .agents/skills (Cursor, Codex and Copilot read it). Claude Code doesn’t, so a relative link stays in .claude/skills. Asks first; the originals go to the backup folder.'),
    plan.moves.length ? h('ul', null, plan.moves.map(moveLine)) : h('p', { class: 'small' }, icon('pass'), ' Nothing to move.'),
    skipped.length ? h('details', { class: 'hint' }, h('summary', { class: 'small' }, `${skipped.length} left alone`), h('ul', null, skipped)) : null,
  );
}

export function auditView(host: AuditTabHost): Node {
  const state = view.state;
  if (!state) {
    refreshAudit(host);
    return h('div', { class: 'audit', 'aria-busy': 'true' }, h('div', { class: 'panel' }, skeleton(5)), h('p', { class: 'muted small center' }, 'Reviewing what your agents load…'));
  }
  return h(
    'div',
    { class: 'audit' },
    h('p', { class: 'muted small' }, icon('shield'), ' Read-only: nothing here runs a skill, a hook or an MCP server. Changes ask first and keep a backup.'),
    findingsPanel(host, state),
    snapshotPanel(host, state),
    contextPanel(state),
    pluginsPanel(host, state),
    unifyPanel(host, state),
  );
}
