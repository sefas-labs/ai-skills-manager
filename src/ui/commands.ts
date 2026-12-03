import * as vscode from 'vscode';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentCommand, AgentCommandAgent, AgentCommandFolders, buildAgentCommands } from '../core/agent-commands';
import { buildSlashCommands, CommandFolder, scanCommandFolders, skillCandidates, SlashCommand, SOURCE_LABEL } from '../core/commands';
import { tildify } from '../core/paths';
import { PLUGINS_ROOT_ENV, scanClaudePlugins, SettingsFile } from '../core/plugin-commands';
import { UserError } from '../core/types';
import type { DiscoveryResult } from '../core/types';
import type { ViewAgentCommand, ViewAgentCommands, ViewCommandsState, ViewSkillNotInClaude, ViewSlashCommand } from '../shared/protocol';
import type { SkillsService } from './service';

const CLAUDE_CODE_PROVIDER_ID = 'claude-code';
export const BUILTIN_COMMANDS_DOCS_URL = 'https://code.claude.com/docs/en/commands';
const MAX_COPY_LENGTH = 300;
const OTHER_AGENTS: readonly AgentCommandAgent[] = ['cursor', 'codex', 'copilot'];
/** `/name`, `$name` or `/prompts:name`: what the Copy button may put on the clipboard. */
const COPYABLE_PREFIXES = ['/', '$'];
const STATUS_MESSAGE_MS = 2500;

/** Commands tab on the host side: builds the list of /commands Claude Code offers in the first workspace folder. */
export class CommandsController {
  /** Files listed in the last state: the only ones the webview may ask to open. */
  private openableFiles = new Set<string>();

  constructor(private readonly service: SkillsService) {}

  async state(): Promise<ViewCommandsState> {
    const home = os.homedir();
    const workspaceFolder = this.service.discoveryContext().workspaceFolders[0];
    const result = this.service.current;
    const pluginsRoot = process.env[PLUGINS_ROOT_ENV] || path.join(home, '.claude', 'plugins');
    const personalCommands = path.join(home, '.claude', 'commands');

    const commandFolders: CommandFolder[] = [{ dir: personalCommands, source: 'personal-command' }];
    // Highest precedence first: local, project, user.
    const settingsFiles: SettingsFile[] = [];
    if (workspaceFolder) {
      commandFolders.push({ dir: path.join(workspaceFolder, '.claude', 'commands'), source: 'project-command' });
      settingsFiles.push({ file: path.join(workspaceFolder, '.claude', 'settings.local.json'), scope: 'local' });
      settingsFiles.push({ file: path.join(workspaceFolder, '.claude', 'settings.json'), scope: 'project' });
    }
    settingsFiles.push({ file: path.join(home, '.claude', 'settings.json'), scope: 'user' });

    const [commandFiles, pluginScan] = await Promise.all([
      scanCommandFolders(commandFolders),
      scanClaudePlugins({ pluginsRoot, settingsFiles, workspaceFolder }),
    ]);
    // Discovery also finds plugin skills (installed and synced from claude.ai). The plugin scan reads the
    // installed ones with their commands, so discovery only adds the plugins that scan doesn't know.
    const scannedPlugins = new Set(pluginScan.plugins.map((plugin) => plugin.name));
    const skills = (result ? skillCandidates(result.skills, result.locations, CLAUDE_CODE_PROVIDER_ID) : []).filter(
      (skill) => skill.source !== 'plugin-skill' || !skill.plugin || !scannedPlugins.has(skill.plugin),
    );
    const list = buildSlashCommands([...skills, ...commandFiles, ...pluginScan.plugins.flatMap((plugin) => plugin.candidates)]);

    const shorten = (file: string | undefined) => (file ? tildify(file, home) : undefined);
    const describeOwner = (owner: NonNullable<SlashCommand['shadowedBy']>): string => {
      const label = SOURCE_LABEL[owner.source];
      return owner.file ? `${label} (${shorten(owner.file)})` : label;
    };
    const toView = (command: SlashCommand): ViewSlashCommand => ({
      command: command.command,
      aliases: command.aliases,
      source: command.source,
      plugin: command.plugin,
      description: command.description,
      argumentHint: command.argumentHint,
      modelInvocable: command.modelInvocable,
      file: command.file,
      displayFile: shorten(command.file),
      skillId: command.skillId,
      shadowedBy: command.shadowedBy ? describeOwner(command.shadowedBy) : undefined,
      issues: command.issues,
    });

    const agents = await this.otherAgents(result, home, workspaceFolder);
    const agentFiles = agents.flatMap((agent) => [...agent.commands, ...agent.notTypeable]);
    this.openableFiles = new Set([...list.commands, ...list.claudeOnly, ...agentFiles].flatMap((command) => (command.file ? [command.file] : [])));
    const runnableByPlugin = new Map<string, number>();
    for (const command of list.commands) {
      if (command.plugin && !command.shadowedBy) runnableByPlugin.set(command.plugin, (runnableByPlugin.get(command.plugin) ?? 0) + 1);
    }

    return {
      commands: list.commands.map(toView),
      claudeOnly: list.claudeOnly.map(toView),
      plugins: pluginScan.plugins.map((plugin) => ({
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        enabled: plugin.enabled,
        decidedBy: shorten(plugin.decidedBy),
        commandCount: runnableByPlugin.get(plugin.name) ?? 0,
        issues: plugin.issues,
      })),
      notInClaude: result ? this.notInClaude(result, new Set(skills.map((skill) => skill.name))) : [],
      issues: pluginScan.issues,
      claudeScanned: result?.providers.some((provider) => provider.id === CLAUDE_CODE_PROVIDER_ID) ?? false,
      folders: { personalCommands: tildify(personalCommands, home), plugins: tildify(pluginsRoot, home) },
      agents,
    };
  }

  /** Cursor, Codex and Copilot: their skills plus their command or prompt files. */
  private async otherAgents(result: DiscoveryResult | undefined, home: string, workspaceFolder: string | undefined): Promise<ViewAgentCommands[]> {
    const input = this.service.customizationInput(this.service.discoveryContext());
    const codexHome = input.codexHome || path.join(home, '.codex');
    const folders: AgentCommandFolders = {
      cursorCommands: [
        ...(workspaceFolder ? [{ dir: path.join(workspaceFolder, '.cursor', 'commands'), scope: 'project' as const }] : []),
        { dir: path.join(home, '.cursor', 'commands'), scope: 'user' },
      ],
      copilotPrompts: [
        ...(workspaceFolder ? [{ dir: path.join(workspaceFolder, '.github', 'prompts'), scope: 'project' as const }] : []),
        // ⚠️ The VS Code profile's prompts folder: where "Chat: New Prompt File" saves user prompts (same as the Config tab).
        ...(input.vscodeUserDir ? [{ dir: path.join(input.vscodeUserDir, 'prompts'), scope: 'user' as const }] : []),
      ],
      codexPrompts: [{ dir: path.join(codexHome, 'prompts'), scope: 'user' }],
    };
    const shorten = (file: string | undefined) => (file ? tildify(file, home) : undefined);
    const foldersByAgent: Record<AgentCommandAgent, AgentCommandFolders[keyof AgentCommandFolders]> = {
      cursor: folders.cursorCommands,
      copilot: folders.copilotPrompts,
      codex: folders.codexPrompts,
    };
    const describe = (entry: AgentCommand) => shorten(entry.file) ?? entry.name;
    const scannedIds = new Set(result?.providers.map((provider) => provider.id) ?? []);
    const toView = (entry: AgentCommand): ViewAgentCommand => ({
      command: entry.command,
      source: entry.source,
      scope: entry.scope,
      description: entry.description,
      argumentHint: entry.argumentHint,
      modelInvocable: entry.modelInvocable,
      deprecated: entry.deprecated,
      file: entry.file,
      displayFile: shorten(entry.file),
      skillId: entry.skillId,
      sameNameAs: entry.sameNameAs,
      issues: entry.issues,
    });
    return Promise.all(
      OTHER_AGENTS.map(async (agent) => {
        const list = await buildAgentCommands(agent, result?.skills ?? [], result?.locations ?? [], folders, describe);
        return {
          agent,
          agentName: this.service.providerName(agent),
          scanned: scannedIds.has(agent),
          commands: list.commands.map(toView),
          notTypeable: list.notTypeable.map(toView),
          folders: foldersByAgent[agent].map((folder) => shorten(folder.dir) ?? folder.dir),
        };
      }),
    );
  }

  /** Skills some agent loads but Claude Code doesn't, by name (skipping names Claude Code has from elsewhere). */
  private notInClaude(result: DiscoveryResult, claudeNames: Set<string>): ViewSkillNotInClaude[] {
    const byName = new Map<string, ViewSkillNotInClaude>();
    for (const skill of result.skills) {
      if (skill.visibleTo.includes(CLAUDE_CODE_PROVIDER_ID) || skill.visibleTo.length === 0 || claudeNames.has(skill.name)) continue;
      const agents = skill.visibleTo.map((id) => this.service.providerName(id));
      const known = byName.get(skill.name);
      if (known) known.agents = [...new Set([...known.agents, ...agents])];
      else byName.set(skill.name, { name: skill.name, skillId: skill.id, agents, locationLabel: this.service.location(skill.locationId)?.label });
    }
    return [...byName.values()].sort((first, second) => first.name.localeCompare(second.name));
  }

  async openFile(file: string): Promise<void> {
    if (!this.openableFiles.has(file)) throw new UserError('That file is not in the commands list any more. Refresh the dashboard.');
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
  }

  async copy(command: string): Promise<void> {
    const copyable = COPYABLE_PREFIXES.some((prefix) => command.startsWith(prefix));
    if (!copyable || command.length > MAX_COPY_LENGTH) return;
    await vscode.env.clipboard.writeText(command);
    vscode.window.setStatusBarMessage(`Copied ${command}`, STATUS_MESSAGE_MS);
  }

  async openDocs(): Promise<void> {
    await vscode.env.openExternal(vscode.Uri.parse(BUILTIN_COMMANDS_DOCS_URL));
  }
}
