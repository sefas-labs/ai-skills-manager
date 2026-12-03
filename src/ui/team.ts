import * as vscode from 'vscode';
import * as os from 'node:os';
import * as path from 'node:path';
import { tildify } from '../core/paths';
import {
  discoverAgents,
  installAgents,
  installTeamSkill,
  loadTeamTemplates,
  planAgentInstall,
  readAgentTeamsSetting,
  readTeamConfig,
  teamPaths,
  teamSkillStatus,
  TeamTemplates,
  writeTeamConfig,
} from '../core/team';
import { AGENT_TEAMS_ENV, defaultTeam, describeTeam, parseTeamConfig, validateTeamConfig } from '../core/team-config';
import { UserError } from '../core/types';
import type { TeamScope, ViewTeamFile, ViewTeamSkill, ViewTeamState } from '../shared/protocol';
import type { SkillsService } from './service';

const DOCS_URLS = {
  'agent-teams': 'https://code.claude.com/docs/en/agent-teams',
  subagents: 'https://code.claude.com/docs/en/sub-agents',
} as const;

const AGENT_TEAMS_SNIPPET = JSON.stringify({ env: { [AGENT_TEAMS_ENV]: '1' } }, null, 2);
const CLAUDE_CODE_PROVIDER_ID = 'claude-code';

/** Team tab on the host side: reads the team, agents and /team skill, and writes them after a confirmation. */
export class TeamController {
  private templates: TeamTemplates | undefined;

  constructor(
    private readonly service: SkillsService,
    private readonly templatesDir: string,
  ) {}

  private async bundled(): Promise<TeamTemplates> {
    this.templates ??= await loadTeamTemplates(this.templatesDir);
    return this.templates;
  }

  private workspaceRoot(): string | undefined {
    return this.service.discoveryContext().workspaceFolders[0];
  }

  private scopes(): TeamScope[] {
    return this.workspaceRoot() ? ['workspace', 'global'] : ['global'];
  }

  private rootFor(scope: TeamScope): string {
    if (scope === 'global') return os.homedir();
    const root = this.workspaceRoot();
    if (!root) throw new UserError('Open a folder to use a team for this workspace.');
    return root;
  }

  private writeBlocker(scope: TeamScope): string | undefined {
    if (scope === 'workspace' && !vscode.workspace.isTrusted) return 'This workspace is not trusted (Restricted Mode).';
    return undefined;
  }

  private assertWritable(scope: TeamScope): void {
    const blocker = this.writeBlocker(scope);
    if (blocker) throw new UserError(blocker);
  }

  private display(file: string): string {
    return tildify(file, os.homedir());
  }

  async state(): Promise<ViewTeamState> {
    const templates = await this.bundled();
    const scopes = this.scopes();

    const files: ViewTeamFile[] = [];
    const skill: ViewTeamSkill[] = [];
    for (const scope of scopes) {
      const paths = teamPaths(this.rootFor(scope));
      const blocker = this.writeBlocker(scope);
      const read = await readTeamConfig(paths.configFile);
      files.push({ scope, displayPath: this.display(paths.configFile), exists: read.exists, writable: !blocker, readOnlyReason: blocker, config: read.config, issues: read.issues });
      const status = await teamSkillStatus(paths.skillsDir, templates);
      skill.push({ scope, displayPath: this.display(status.dir), exists: status.exists, isSymlink: status.isSymlink, matchesBundled: status.matchesBundled, writable: !blocker, readOnlyReason: blocker });
    }
    const effectiveFile = files.find((file) => file.exists);

    const agents = await discoverAgents(scopes.map((scope) => ({ dir: teamPaths(this.rootFor(scope)).agentsDir, scope })));
    const agentTeams = await readAgentTeamsSetting(this.settingsFiles());
    const skillNames = (this.service.current?.skills ?? []).filter((skillRecord) => skillRecord.visibleTo.includes(CLAUDE_CODE_PROVIDER_ID)).map((skillRecord) => skillRecord.name);

    return {
      files,
      effective: effectiveFile ? effectiveFile.scope : 'default',
      defaultConfig: parseTeamConfig(templates.defaultTeamText).config ?? defaultTeam(),
      agents: agents.map((agent) => ({
        name: agent.name,
        scope: agent.scope,
        displayFile: this.display(agent.file),
        description: agent.description,
        model: agent.model,
        color: agent.color,
        tools: agent.tools,
        issues: agent.issues,
      })),
      bundledAgents: templates.agents.map((agent) => ({ name: agent.name, description: agent.description, color: agent.color })),
      skill,
      agentTeams: {
        state: agentTeams.state,
        source: agentTeams.source ? this.display(agentTeams.source) : undefined,
        unreadable: agentTeams.unreadable.map((file) => this.display(file)),
      },
      skillSuggestions: [...new Set(skillNames)].sort(),
    };
  }

  /** Claude Code settings files, highest precedence first: local, project, user. */
  private settingsFiles(): string[] {
    const workspaceRoot = this.workspaceRoot();
    const workspaceFiles = workspaceRoot ? [path.join(workspaceRoot, '.claude', 'settings.local.json'), path.join(workspaceRoot, '.claude', 'settings.json')] : [];
    return [...workspaceFiles, path.join(os.homedir(), '.claude', 'settings.json')];
  }

  /** Returns true when the file was written. */
  async save(scope: TeamScope, draft: unknown): Promise<boolean> {
    this.assertWritable(scope);
    const checked = validateTeamConfig(draft);
    if (!checked.config) {
      const firstError = checked.issues.find((issue) => issue.severity === 'error');
      throw new UserError(`The team has errors: ${firstError?.message ?? 'invalid team'}`);
    }
    const file = teamPaths(this.rootFor(scope)).configFile;
    const exists = (await readTeamConfig(file)).exists;
    const usedWhere =
      scope === 'workspace'
        ? '/team uses it in this workspace, instead of the global team.'
        : '/team uses it in every project that has no .claude/team.json of its own.';
    const detail = [
      `File: ${this.display(file)}`,
      usedWhere,
      '',
      ...describeTeam(checked.config),
      '',
      exists ? 'The current file is kept in the backup folder.' : 'The file is created.',
    ].join('\n');
    const action = exists ? 'Replace' : 'Save';
    const where = scope === 'workspace' ? 'this workspace' : 'your user folder (all projects)';
    const choice = await vscode.window.showInformationMessage(`Save the team for ${where}?`, { modal: true, detail }, action);
    if (choice !== action) return false;

    await writeTeamConfig(file, checked.config, this.service.backupDir);
    void vscode.window.showInformationMessage(`Team saved to ${this.display(file)}.`, 'Open team.json').then((picked) => {
      if (picked) void vscode.window.showTextDocument(vscode.Uri.file(file));
    });
    return true;
  }

  async installSkill(scope: TeamScope): Promise<boolean> {
    this.assertWritable(scope);
    const templates = await this.bundled();
    const skillsDir = teamPaths(this.rootFor(scope)).skillsDir;
    const status = await teamSkillStatus(skillsDir, templates);
    if (status.exists && status.matchesBundled) {
      void vscode.window.showInformationMessage(`/team is already installed in ${this.display(status.dir)}.`);
      return false;
    }
    const visibility =
      scope === 'global'
        ? 'Claude Code loads it in every project. Cursor and GitHub Copilot also read ~/.claude/skills, but /team only works in Claude Code (it uses subagents).'
        : 'Claude Code loads it in this workspace. If ~/.claude/skills/team also exists, Claude Code uses that one: personal skills win over project skills.';
    const detail = [
      `Into: ${this.display(status.dir)}`,
      `Files: ${templates.skillFiles.map((file) => file.path).join(', ')}`,
      visibility,
      status.exists ? 'The current folder is moved to the backup folder.' : '',
      'Nothing is executed. Files are written without execute permission.',
    ]
      .filter(Boolean)
      .join('\n');
    const action = status.exists ? 'Replace' : 'Install';
    const choice = await vscode.window.showInformationMessage(`${action} the /team skill?`, { modal: true, detail }, action);
    if (choice !== action) return false;

    const result = await installTeamSkill(skillsDir, templates, { backupRoot: this.service.backupDir, stagingRoot: this.service.stagingDir });
    await this.service.refresh();
    const message = result.backupDir ? `Installed /team in ${this.display(result.targetDir)}. The previous version was kept as a backup.` : `Installed /team in ${this.display(result.targetDir)}.`;
    void vscode.window.showInformationMessage(message);
    return true;
  }

  async installAgents(scope: TeamScope, names: string[]): Promise<boolean> {
    this.assertWritable(scope);
    const templates = await this.bundled();
    const agentsDir = teamPaths(this.rootFor(scope)).agentsDir;
    const plan = await planAgentInstall(agentsDir, templates, names);
    const toCreate = plan.filter((item) => !item.exists);
    const alreadyThere = plan.filter((item) => item.exists);
    if (!toCreate.length) {
      void vscode.window.showInformationMessage('Those agents already exist there. Existing agent files are never replaced.');
      return false;
    }
    const detail = [
      `Into: ${this.display(agentsDir)}`,
      `Creates: ${toCreate.map((item) => item.agent.fileName).join(', ')}`,
      alreadyThere.length ? `Keeps your existing: ${alreadyThere.map((item) => item.agent.fileName).join(', ')}` : '',
      scope === 'workspace' ? 'Claude Code uses project agents before user agents with the same name.' : 'Available to Claude Code in every project.',
    ]
      .filter(Boolean)
      .join('\n');
    const choice = await vscode.window.showInformationMessage(`Install ${toCreate.length} agent${toCreate.length === 1 ? '' : 's'}?`, { modal: true, detail }, 'Install');
    if (choice !== 'Install') return false;

    const result = await installAgents(toCreate);
    const keptNote = result.kept.length ? ` Kept ${result.kept.length} that appeared in the meantime.` : '';
    void vscode.window.showInformationMessage(`Installed ${result.created.length} agent${result.created.length === 1 ? '' : 's'} in ${this.display(agentsDir)}.${keptNote}`);
    return true;
  }

  async openConfig(scope: TeamScope): Promise<void> {
    const file = teamPaths(this.rootFor(scope)).configFile;
    if (!(await readTeamConfig(file)).exists) {
      void vscode.window.showInformationMessage('There is no team.json there yet. Save the team first.');
      return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
  }

  async openAgent(name: string, scope: TeamScope): Promise<void> {
    const agents = await discoverAgents([{ dir: teamPaths(this.rootFor(scope)).agentsDir, scope }]);
    const agent = agents.find((candidate) => candidate.name === name);
    if (!agent) throw new UserError(`No agent named "${name}" in ${scope === 'workspace' ? 'this workspace' : '~/.claude/agents'}. Refresh the dashboard.`);
    await vscode.window.showTextDocument(vscode.Uri.file(agent.file), { preview: true });
  }

  async copyAgentTeamsSnippet(): Promise<void> {
    await vscode.env.clipboard.writeText(AGENT_TEAMS_SNIPPET);
    void vscode.window.showInformationMessage(
      'Copied. Paste it into ~/.claude/settings.json (all projects) or .claude/settings.local.json (this workspace). If the file already has an "env" block, add only the line inside it.',
    );
  }

  async openDocs(topic: keyof typeof DOCS_URLS): Promise<void> {
    await vscode.env.openExternal(vscode.Uri.parse(DOCS_URLS[topic]));
  }
}
