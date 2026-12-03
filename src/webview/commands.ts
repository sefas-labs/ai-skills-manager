/* Commands tab: what you type to run a skill or a saved prompt in each agent.
 * Claude Code: your skills and command files, enabled plugins and skills synced
 * from claude.ai, with its naming rules (src/core/commands.ts). Cursor, Codex and
 * Copilot: their skills and command or prompt files (src/core/agent-commands.ts).
 * This view groups and filters the lists, and offers Copy, Open and Details. */
import type { AgentCommandAgent } from '../core/agent-commands';
import type { CommandSource } from '../core/commands';
import type { ViewAgentCommand, ViewAgentCommands, ViewCommandPlugin, ViewCommandsState, ViewSlashCommand, WebviewToHost } from '../shared/protocol';
import { button, chip, h, sevIcon } from './dom';
import { issueList } from './skillDetail';

export interface CommandsTabHost {
  send(message: WebviewToHost): void;
  render(): void;
  /** Opens the Skills tab on this skill. */
  showSkill(skillId: string): void;
}

type CommandFilter = 'all' | 'yours' | 'plugins' | 'claude-ai';
const FILTERS: readonly CommandFilter[] = ['all', 'yours', 'plugins', 'claude-ai'];
const FILTER_LABEL: Record<CommandFilter, string> = { all: 'All', yours: 'Yours', plugins: 'Plugins', 'claude-ai': 'claude.ai' };
const COMMAND_FILE_SOURCES: ReadonlySet<CommandSource> = new Set(['personal-command', 'project-command', 'plugin-command']);
const COPIED_FEEDBACK_MS = 1500;

type CommandsAgent = 'claude-code' | AgentCommandAgent;
const AGENT_ORDER: readonly CommandsAgent[] = ['claude-code', 'cursor', 'codex', 'copilot'];
const CLAUDE_CODE_NAME = 'Claude Code';

const view = {
  state: null as ViewCommandsState | null,
  requested: false,
  query: '',
  filter: 'all' as CommandFilter,
  agent: 'claude-code' as CommandsAgent,
};

// ---------- messages from the host ----------

export function onCommandsState(state: ViewCommandsState): void {
  view.state = state;
  view.requested = false;
}

/** Ask the host for a fresh list (skills, command files or plugins may have changed). */
export function refreshCommands(host: CommandsTabHost): void {
  if (view.requested) return;
  view.requested = true;
  host.send({ type: 'getCommands' });
}

function agentList(state: ViewCommandsState, agent: CommandsAgent): ViewAgentCommands | undefined {
  return state.agents?.find((candidate) => candidate.agent === agent);
}

function countFor(state: ViewCommandsState, agent: CommandsAgent): number {
  if (agent === 'claude-code') return state.commands.length;
  return agentList(state, agent)?.commands.length ?? 0;
}

/** Commands listed for the chosen agent (Claude Code: the same number as the All filter), once loaded. */
export function commandCount(): number | undefined {
  return view.state ? countFor(view.state, view.agent) : undefined;
}

// ---------- helpers ----------

function filterOf(source: CommandSource): CommandFilter {
  if (source === 'plugin-skill' || source === 'plugin-command') return 'plugins';
  if (source === 'synced-skill') return 'claude-ai';
  return 'yours';
}

interface GroupInfo {
  key: string;
  title: string;
  hint?: string;
}

function groupOf(command: ViewSlashCommand, state: ViewCommandsState): GroupInfo {
  switch (command.source) {
    case 'personal-skill':
      return { key: 'personal-skill', title: 'Personal skills', hint: '~/.claude/skills' };
    case 'personal-command':
      return { key: 'personal-command', title: 'Personal commands', hint: `${state.folders.personalCommands} · ❓ not in Claude Code's current docs` };
    case 'project-skill':
    case 'nested-skill':
      return { key: 'project-skill', title: 'Project skills', hint: '.claude/skills' };
    case 'project-command':
      return { key: 'project-command', title: 'Project commands', hint: '.claude/commands' };
    case 'plugin-skill':
    case 'plugin-command': {
      const plugin = state.plugins.find((candidate) => candidate.name === command.plugin);
      return { key: `plugin:${command.plugin}`, title: `Plugin ${command.plugin}`, hint: plugin?.version ? `v${plugin.version}` : undefined };
    }
    case 'synced-skill':
      return { key: 'synced-skill', title: 'Synced from claude.ai', hint: '~/.claude/skills/synced' };
  }
}

function matchesQuery(command: ViewSlashCommand, words: string[]): boolean {
  const haystack = [command.command, ...command.aliases, command.description ?? '', command.argumentHint ?? ''].join(' ').toLowerCase();
  return words.every((word) => haystack.includes(word));
}

function worstSeverity(command: ViewSlashCommand): 'error' | 'warning' | undefined {
  if (command.issues.some((issue) => issue.severity === 'error')) return 'error';
  if (command.issues.some((issue) => issue.severity === 'warning')) return 'warning';
  return undefined;
}

function aliasNote(command: ViewSlashCommand): string {
  const names = command.aliases.join(', ');
  return command.source === 'synced-skill' ? `Also runs as ${names} while no other command uses that name.` : `Also runs as ${names} (its folder name).`;
}

function docsLink(host: CommandsTabHost, label: string): HTMLElement {
  return h('button', { class: 'linkish', type: 'button', onClick: () => host.send({ type: 'openCommandsDocs' }) }, label);
}

// ---------- view ----------

export function commandsView(host: CommandsTabHost): Node {
  const state = view.state;
  if (!state) {
    refreshCommands(host);
    return h('div', { class: 'empty' }, h('p', null, 'Reading your commands…'));
  }
  if (view.agent !== 'claude-code') {
    const list = agentList(state, view.agent);
    if (list) return h('div', { class: 'commands' }, agentPicker(host, state), agentCommandsView(host, list));
  }
  const listEl = h('div', { class: 'cmd-list' });
  const fillList = () => listEl.replaceChildren(...commandGroups(host, state));
  fillList();

  return h(
    'div',
    { class: 'commands' },
    agentPicker(host, state),
    h(
      'p',
      { class: 'muted intro' },
      'What you can type after / in Claude Code in this workspace: your skills and command files, enabled plugins and skills synced from claude.ai. ',
      docsLink(host, 'Built-in commands'),
      ' (/help, /compact…) are not listed.',
    ),
    state.claudeScanned ? null : h('div', { class: 'banner warn' }, 'Claude Code is left out of skillsManager.providers, so your skills are not listed. Plugins and command files still are.'),
    state.issues.length ? issueList(state.issues) : null,
    toolbar(host, state, fillList),
    listEl,
    h('div', { class: 'cards setup' }, pluginsCard(state), notInClaudeCard(host, state), claudeOnlyCard(host, state), notListedCard(host)),
  );
}

function toolbar(host: CommandsTabHost, state: ViewCommandsState, fillList: () => void): HTMLElement {
  const countFor = (filter: CommandFilter) => state.commands.filter((command) => filter === 'all' || filterOf(command.source) === filter).length;
  return h(
    'div',
    { class: 'toolbar' },
    h('input', {
      type: 'search',
      class: 'search',
      placeholder: 'Search commands and descriptions',
      value: view.query,
      'aria-label': 'Search commands',
      onInput: (event: Event) => {
        view.query = (event.target as HTMLInputElement).value;
        fillList();
      },
    }),
    h(
      'div',
      { class: 'segmented', role: 'group', 'aria-label': 'Show' },
      ...FILTERS.map((filter) =>
        h(
          'button',
          {
            type: 'button',
            class: view.filter === filter ? 'seg active' : 'seg',
            'aria-pressed': view.filter === filter ? 'true' : 'false',
            onClick: () => {
              view.filter = filter;
              host.render();
            },
          },
          `${FILTER_LABEL[filter]} (${countFor(filter)})`,
        ),
      ),
    ),
  );
}

function commandGroups(host: CommandsTabHost, state: ViewCommandsState): Node[] {
  const words = view.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = state.commands.filter((command) => (view.filter === 'all' || filterOf(command.source) === view.filter) && matchesQuery(command, words));
  if (!visible.length) {
    const message = state.commands.length ? 'No commands match.' : 'No commands yet. Add a skill to ~/.claude/skills or .claude/skills, or enable a Claude Code plugin.';
    return [h('p', { class: 'muted pad' }, message)];
  }
  const groups = new Map<string, { info: GroupInfo; commands: ViewSlashCommand[] }>();
  for (const command of visible) {
    const info = groupOf(command, state);
    const group = groups.get(info.key) ?? { info, commands: [] };
    group.commands.push(command);
    groups.set(info.key, group);
  }
  return [...groups.values()].map(({ info, commands }) =>
    h(
      'section',
      { class: 'cmd-group' },
      h('h3', null, info.title, h('span', { class: 'chip subtle' }, String(commands.length)), info.hint ? h('span', { class: 'muted small mono' }, info.hint) : null),
      ...commands.map((command) => commandRow(host, command)),
    ),
  );
}

function commandRow(host: CommandsTabHost, command: ViewSlashCommand): HTMLElement {
  const copyButton = copyButtonFor(host, command.command);
  const file = command.file;
  const skillId = command.skillId;
  const severity = worstSeverity(command);
  return h(
    'div',
    { class: command.shadowedBy ? 'cmd shadowed' : 'cmd' },
    h(
      'div',
      { class: 'cmd-head' },
      severity ? sevIcon(severity) : null,
      h('code', { class: 'cmd-name' }, command.command),
      command.argumentHint ? h('span', { class: 'cmd-hint' }, command.argumentHint) : null,
      COMMAND_FILE_SOURCES.has(command.source) ? chip('command file', 'subtle', 'A Markdown command file, the older format. It works like a skill.') : null,
      command.modelInvocable ? null : chip('only you', 'subtle', 'disable-model-invocation: Claude never runs it on its own.'),
      command.shadowedBy ? chip("doesn't run", 'warn', `Something else runs as ${command.command}`) : null,
      h(
        'span',
        { class: 'cmd-actions' },
        copyButton,
        file ? button('Open', () => host.send({ type: 'openCommandFile', file }), { kind: 'link', title: command.displayFile }) : null,
        skillId ? button('Details', () => host.showSkill(skillId), { kind: 'link', title: 'Show it in the Skills tab' }) : null,
      ),
    ),
    h('div', { class: command.description ? 'desc' : 'desc muted', title: command.description ?? '' }, command.description ?? 'No description'),
    command.aliases.length ? h('div', { class: 'cmd-note muted' }, aliasNote(command)) : null,
    command.shadowedBy ? h('div', { class: 'cmd-note warn' }, `${command.command} runs the ${command.shadowedBy} instead.`) : null,
    command.issues.length ? issueList(command.issues) : null,
  );
}

// ---------- cards ----------

function pluginDetail(plugin: ViewCommandPlugin): string {
  const decided = plugin.decidedBy ? `set in ${plugin.decidedBy}` : 'not enabled in any settings file';
  if (!plugin.enabled) return decided;
  return `${plugin.commandCount} command${plugin.commandCount === 1 ? '' : 's'} · ${decided}`;
}

function pluginsCard(state: ViewCommandsState): HTMLElement {
  return h(
    'div',
    { class: 'card' },
    h('h3', null, 'Claude Code plugins'),
    state.plugins.length
      ? h(
          'ul',
          { class: 'plain' },
          ...state.plugins.map((plugin) =>
            h(
              'li',
              null,
              h('div', { class: 'plugin-line' }, h('span', { class: plugin.enabled ? 'name' : 'name muted' }, plugin.name), plugin.version ? chip(`v${plugin.version}`, 'subtle') : null, plugin.enabled ? chip('on', 'scope-global') : chip('off', 'subtle')),
              h('div', { class: 'muted small' }, pluginDetail(plugin)),
              plugin.issues.length ? issueList(plugin.issues) : null,
            ),
          ),
        )
      : h('p', { class: 'muted small' }, `No plugins installed (${state.folders.plugins}).`),
  );
}

function notInClaudeCard(host: CommandsTabHost, state: ViewCommandsState): HTMLElement | null {
  if (!state.notInClaude.length) return null;
  return h(
    'div',
    { class: 'card attention' },
    h('h3', null, 'Not in Claude Code'),
    h('p', { class: 'muted small' }, 'Other agents load these skills, but Claude Code only reads ~/.claude/skills and .claude/skills. Link or copy one there to use it as a /command.'),
    h(
      'ul',
      { class: 'plain' },
      ...state.notInClaude.map((skill) =>
        h(
          'li',
          null,
          h('code', null, skill.name),
          h('span', { class: 'muted small' }, ` ${skill.agents.join(', ')}${skill.locationLabel ? ` · ${skill.locationLabel}` : ''} `),
          button('Details', () => host.showSkill(skill.skillId), { kind: 'link', title: 'Show it in the Skills tab' }),
        ),
      ),
    ),
  );
}

function claudeOnlyCard(host: CommandsTabHost, state: ViewCommandsState): HTMLElement | null {
  if (!state.claudeOnly.length) return null;
  const item = (command: ViewSlashCommand) => {
    const file = command.file;
    return h(
      'li',
      null,
      h('code', null, command.command),
      ' ',
      file ? button('Open', () => host.send({ type: 'openCommandFile', file }), { kind: 'link', title: command.displayFile }) : null,
    );
  };
  return h(
    'div',
    { class: 'card' },
    h('h3', null, 'Only Claude uses these'),
    h('p', { class: 'muted small' }, 'Skills with user-invocable: false. Claude loads them when they are relevant; they are not in the / menu, and typing them runs nothing.'),
    h('ul', { class: 'plain' }, ...state.claudeOnly.map(item)),
  );
}

function notListedCard(host: CommandsTabHost): HTMLElement {
  return h(
    'div',
    { class: 'card' },
    h('h3', null, 'Also in the / menu, not listed here'),
    h(
      'ul',
      { class: 'plain small' },
      h('li', null, 'Built-in commands and bundled skills (/help, /compact, /init…). ', docsLink(host, 'See the list')),
      h('li', null, 'Prompts from MCP servers (/mcp__<server>__<prompt>).'),
      h('li', null, 'Skills and plugins your organization manages (enterprise folder, managed settings).'),
    ),
  );
}

// ---------- other agents ----------

function agentName(state: ViewCommandsState, agent: CommandsAgent): string {
  if (agent === 'claude-code') return CLAUDE_CODE_NAME;
  return agentList(state, agent)?.agentName ?? agent;
}

function agentPicker(host: CommandsTabHost, state: ViewCommandsState): HTMLElement {
  const available = AGENT_ORDER.filter((agent) => agent === 'claude-code' || agentList(state, agent));
  return h(
    'div',
    { class: 'segmented agent-picker', role: 'group', 'aria-label': 'Agent' },
    ...available.map((agent) =>
      h(
        'button',
        {
          type: 'button',
          class: view.agent === agent ? 'seg active' : 'seg',
          'aria-pressed': view.agent === agent ? 'true' : 'false',
          onClick: () => {
            view.agent = agent;
            view.query = '';
            host.render();
          },
        },
        `${agentName(state, agent)} (${countFor(state, agent)})`,
      ),
    ),
  );
}

const AGENT_INTRO: Record<AgentCommandAgent, string> = {
  cursor: 'What you can type after / in Cursor’s chat: the skills Cursor loads, and command files (the older format; /migrate-to-skills converts them).',
  codex: 'In Codex you mention a skill with $name, or pick one with /skills. Custom prompts run as /prompts:name; Codex has deprecated them in favour of skills.',
  copilot: 'What you can type after / in Copilot Chat in VS Code: skills and prompt files. Prompt files run only in Local sessions.',
};

const AGENT_FILES_TITLE: Record<AgentCommandAgent, string> = {
  cursor: 'Command files',
  codex: 'Custom prompts',
  copilot: 'Prompt files',
};

const SCOPE_TITLE: Record<ViewAgentCommand['scope'], string> = { project: 'Project', user: 'Yours', admin: 'Managed' };

function agentCommandsView(host: CommandsTabHost, list: ViewAgentCommands): Node {
  const listEl = h('div', { class: 'cmd-list' });
  const fillList = () => listEl.replaceChildren(...agentGroups(host, list));
  fillList();
  return h(
    'div',
    null,
    h('p', { class: 'muted intro' }, AGENT_INTRO[list.agent]),
    list.scanned ? null : h('div', { class: 'banner warn' }, `${list.agentName} is left out of skillsManager.providers, so its skills are not listed.`),
    h(
      'div',
      { class: 'toolbar' },
      h('input', {
        type: 'search',
        class: 'search',
        placeholder: 'Search commands and descriptions',
        value: view.query,
        'aria-label': 'Search commands',
        onInput: (event: Event) => {
          view.query = (event.target as HTMLInputElement).value;
          fillList();
        },
      }),
    ),
    listEl,
    h('div', { class: 'cards setup' }, foldersCard(list), notTypeableCard(host, list)),
  );
}

function matchesAgentQuery(command: ViewAgentCommand, words: string[]): boolean {
  const haystack = [command.command, command.description ?? '', command.argumentHint ?? ''].join(' ').toLowerCase();
  return words.every((word) => haystack.includes(word));
}

function agentGroups(host: CommandsTabHost, list: ViewAgentCommands): Node[] {
  const words = view.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = list.commands.filter((command) => matchesAgentQuery(command, words));
  if (!visible.length) {
    const message = list.commands.length ? 'No commands match.' : `No skills or ${AGENT_FILES_TITLE[list.agent].toLowerCase()} for ${list.agentName} yet.`;
    return [h('p', { class: 'muted pad' }, message)];
  }
  const groups = new Map<string, { title: string; commands: ViewAgentCommand[] }>();
  for (const command of visible) {
    const kind = command.source === 'skill' ? 'Skills' : AGENT_FILES_TITLE[list.agent];
    const title = `${kind} · ${SCOPE_TITLE[command.scope]}`;
    const group = groups.get(title) ?? { title, commands: [] };
    group.commands.push(command);
    groups.set(title, group);
  }
  return [...groups.values()].map((group) =>
    h(
      'section',
      { class: 'cmd-group' },
      h('h3', null, group.title, h('span', { class: 'chip subtle' }, String(group.commands.length))),
      ...group.commands.map((command) => agentCommandRow(host, command)),
    ),
  );
}

function copyButtonFor(host: CommandsTabHost, command: string): HTMLButtonElement {
  const copyButton = button(
    'Copy',
    () => {
      host.send({ type: 'copyCommand', command });
      copyButton.textContent = 'Copied';
      window.setTimeout(() => {
        copyButton.textContent = 'Copy';
      }, COPIED_FEEDBACK_MS);
    },
    { kind: 'link', title: `Copy ${command}` },
  );
  return copyButton;
}

function agentCommandRow(host: CommandsTabHost, command: ViewAgentCommand): HTMLElement {
  const file = command.file;
  const skillId = command.skillId;
  const severity = command.issues.some((issue) => issue.severity === 'error') ? 'error' : undefined;
  const clashes = command.sameNameAs.length > 0;
  return h(
    'div',
    { class: 'cmd' },
    h(
      'div',
      { class: 'cmd-head' },
      severity ? sevIcon(severity) : null,
      h('code', { class: 'cmd-name' }, command.command),
      command.argumentHint ? h('span', { class: 'cmd-hint' }, command.argumentHint) : null,
      command.deprecated ? chip('older format', 'subtle', command.deprecated) : null,
      command.modelInvocable ? null : chip('only you', 'subtle', 'disable-model-invocation: the agent never runs it on its own.'),
      clashes ? chip('same name', 'warn', 'Another entry has the same command') : null,
      h(
        'span',
        { class: 'cmd-actions' },
        copyButtonFor(host, command.command),
        file ? button('Open', () => host.send({ type: 'openCommandFile', file }), { kind: 'link', title: command.displayFile }) : null,
        skillId ? button('Details', () => host.showSkill(skillId), { kind: 'link', title: 'Show it in the Skills tab' }) : null,
      ),
    ),
    h('div', { class: command.description ? 'desc' : 'desc muted', title: command.description ?? '' }, command.description ?? 'No description'),
    clashes ? h('div', { class: 'cmd-note warn' }, `Also listed as ${command.command}: ${command.sameNameAs.join(', ')}. The agent’s docs don’t say which one runs.`) : null,
    command.deprecated ? h('div', { class: 'cmd-note muted' }, command.deprecated) : null,
    command.issues.length ? issueList(command.issues) : null,
  );
}

function foldersCard(list: ViewAgentCommands): HTMLElement {
  return h(
    'div',
    { class: 'card' },
    h('h3', null, `${AGENT_FILES_TITLE[list.agent]} read from`),
    list.folders.length ? h('ul', { class: 'plain small mono' }, ...list.folders.map((folder) => h('li', null, folder))) : h('p', { class: 'muted small' }, 'Open a folder to see the project ones.'),
    list.agent === 'cursor' ? h('p', { class: 'muted small' }, '⚠️ Cursor’s current docs no longer describe these folders; they are the ones it used for commands.') : null,
  );
}

function notTypeableCard(host: CommandsTabHost, list: ViewAgentCommands): HTMLElement | null {
  if (!list.notTypeable.length) return null;
  return h(
    'div',
    { class: 'card' },
    h('h3', null, `Only ${list.agentName} uses these`),
    h('p', { class: 'muted small' }, 'Skills with user-invocable: false. The agent loads them when they are relevant; they are not slash commands.'),
    h(
      'ul',
      { class: 'plain' },
      ...list.notTypeable.map((command) => {
        const skillId = command.skillId;
        return h('li', null, h('code', null, command.command.replace(/^[/$]/, '')), ' ', skillId ? button('Details', () => host.showSkill(skillId), { kind: 'link', title: 'Show it in the Skills tab' }) : null);
      }),
    ),
  );
}
