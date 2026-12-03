/* Commands tab: every /command Claude Code offers in this workspace — your
 * skills and command files, enabled plugins and skills synced from claude.ai.
 * The host builds the list with Claude Code's naming rules (src/core/commands.ts);
 * this view groups and filters it, and offers Copy, Open and Details. */
import type { CommandSource } from '../core/commands';
import type { ViewCommandPlugin, ViewCommandsState, ViewSlashCommand, WebviewToHost } from '../shared/protocol';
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

const view = {
  state: null as ViewCommandsState | null,
  requested: false,
  query: '',
  filter: 'all' as CommandFilter,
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

/** Commands listed (the same number as the All filter), once the list has loaded. */
export function commandCount(): number | undefined {
  return view.state?.commands.length;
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
  const listEl = h('div', { class: 'cmd-list' });
  const fillList = () => listEl.replaceChildren(...commandGroups(host, state));
  fillList();

  return h(
    'div',
    { class: 'commands' },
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
  const copyButton = button(
    'Copy',
    () => {
      host.send({ type: 'copyCommand', command: command.command });
      copyButton.textContent = 'Copied';
      window.setTimeout(() => {
        copyButton.textContent = 'Copy';
      }, COPIED_FEEDBACK_MS);
    },
    { kind: 'link', title: `Copy ${command.command}` },
  );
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
