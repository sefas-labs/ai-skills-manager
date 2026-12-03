/**
 * Messages between the extension host and the dashboard webview.
 * Only plain JSON crosses this boundary; no tokens or secrets ever do.
 */
import type { CommandSource } from '../core/commands';
import type { Finding } from '../core/inspector';
import type { AgentTeamsState, TeamConfig } from '../core/team-config';
import type { Issue, ProviderSummary, ResolvedLocation, Scope } from '../core/types';
import type { UpdateStatus } from '../core/updates';

export type TeamScope = 'workspace' | 'global';

/** A Claude Code subagent file found on disk. */
export interface ViewAgent {
  name: string;
  scope: TeamScope;
  displayFile: string;
  description?: string;
  model?: string;
  color?: string;
  tools?: string;
  issues: Issue[];
}

/** One team.json location: the workspace's or the user's. */
export interface ViewTeamFile {
  scope: TeamScope;
  displayPath: string;
  exists: boolean;
  writable: boolean;
  readOnlyReason?: string;
  config?: TeamConfig;
  issues: Issue[];
}

export interface ViewTeamSkill {
  scope: TeamScope;
  displayPath: string;
  exists: boolean;
  isSymlink: boolean;
  matchesBundled: boolean;
  writable: boolean;
  readOnlyReason?: string;
}

export interface ViewBundledAgent {
  name: string;
  description: string;
  color?: string;
}

export interface ViewTeamState {
  /** Workspace first (when a folder is open), then global. */
  files: ViewTeamFile[];
  /** The team /team runs with here: the workspace file beats the global one, else the default. */
  effective: TeamScope | 'default';
  defaultConfig: TeamConfig;
  agents: ViewAgent[];
  bundledAgents: ViewBundledAgent[];
  skill: ViewTeamSkill[];
  agentTeams: { state: AgentTeamsState; source?: string; unreadable: string[] };
  /** Names of the skills Claude Code loads, for the role skill picker. */
  skillSuggestions: string[];
}

/** A /command Claude Code offers in this workspace. */
export interface ViewSlashCommand {
  command: string;
  aliases: string[];
  source: CommandSource;
  plugin?: string;
  description?: string;
  argumentHint?: string;
  /** false: `disable-model-invocation`, only you run it. */
  modelInvocable: boolean;
  file?: string;
  displayFile?: string;
  skillId?: string;
  /** What runs under this name instead, e.g. "personal skill (~/.claude/skills/deploy/SKILL.md)". */
  shadowedBy?: string;
  issues: Issue[];
}

export interface ViewCommandPlugin {
  id: string;
  name: string;
  version?: string;
  enabled: boolean;
  /** Settings file that decided `enabled`, shortened with ~. */
  decidedBy?: string;
  /** Commands you can type from this plugin. */
  commandCount: number;
  issues: Issue[];
}

/** A skill other agents load but Claude Code doesn't. */
export interface ViewSkillNotInClaude {
  name: string;
  skillId: string;
  agents: string[];
  locationLabel?: string;
}

export interface ViewCommandsState {
  commands: ViewSlashCommand[];
  /** Skills with `user-invocable: false`: Claude uses them, they're not in the / menu. */
  claudeOnly: ViewSlashCommand[];
  plugins: ViewCommandPlugin[];
  notInClaude: ViewSkillNotInClaude[];
  issues: Issue[];
  /** False when Claude Code is left out of `skillsManager.providers`: its skills aren't scanned. */
  claudeScanned: boolean;
  folders: { personalCommands: string; plugins: string };
}

export interface ViewSkill {
  id: string;
  name: string;
  dirName: string;
  description?: string;
  dir: string;
  displayDir: string;
  realDir: string;
  isSymlink: boolean;
  locationId: string;
  locationLabel: string;
  scope: Scope;
  visibleTo: string[];
  frontmatter: Array<[string, string]>;
  issues: Issue[];
  readOnly: boolean;
  readOnlyReason?: string;
  source?: { url: string; ref: string; commit: string; installedAt: string };
  sourceHint?: string;
  /** Where update information comes from, when the skill is tracked. */
  tracked?: 'lock' | 'gh-skill';
  update?: { status: UpdateStatus; remoteCommit?: string; message?: string; checkedAt: string };
  skillMdLines: number;
}

export interface ViewState {
  scannedAt: string;
  updatesCheckedAt?: string;
  trusted: boolean;
  githubSignedIn: boolean;
  hasWorkspace: boolean;
  providers: ProviderSummary[];
  locations: ResolvedLocation[];
  skills: ViewSkill[];
}

export interface ViewCandidate {
  id: string;
  repoDir: string;
  installName: string;
  name?: string;
  description?: string;
  fileCount: number;
  files: string[];
  skipped: Array<{ path: string; reason: string }>;
  totalBytes: number;
  issues: Issue[];
  findings: Finding[];
  skillMdPreview: string;
  installable: boolean;
  blockReason?: string;
}

export interface ViewInspection {
  owner: string;
  repo: string;
  ref: string;
  commit: string;
  subpath: string;
  url: string;
  notes: string[];
  candidates: ViewCandidate[];
}

export interface ViewStaged {
  candidateId: string;
  installName: string;
  fileCount: number;
  bytes: number;
  findings: Finding[];
}

export interface ViewSkillDetail {
  id: string;
  body: string;
  files: string[];
  truncated: boolean;
}

export type HostToWebview =
  | { type: 'state'; state: ViewState }
  | { type: 'focus'; tab?: 'overview' | 'skills' | 'commands' | 'install' | 'team'; skillId?: string; url?: string; autoInspect?: boolean }
  | { type: 'commands'; commands: ViewCommandsState }
  | { type: 'team'; team: ViewTeamState }
  | { type: 'teamSaved'; scope: TeamScope }
  | { type: 'detail'; detail: ViewSkillDetail }
  | { type: 'inspection'; inspection: ViewInspection }
  | { type: 'staged'; staged: ViewStaged[] }
  | { type: 'installed'; names: string[]; locationLabel: string }
  | { type: 'installCancelled' }
  | { type: 'busy'; op: string; busy: boolean }
  | { type: 'error'; op: string; message: string; code?: string };

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'getDetail'; skillId: string }
  | { type: 'openSkillFile'; skillId: string; rel?: string }
  | { type: 'reveal'; skillId: string }
  | { type: 'copyPath'; skillId: string }
  | { type: 'uninstall'; skillId: string }
  | { type: 'copyMove'; skillId: string }
  | { type: 'removeDuplicates' }
  | { type: 'checkUpdates' }
  | { type: 'update'; skillId: string }
  | { type: 'inspect'; url: string }
  | { type: 'stage'; candidateIds: string[] }
  | { type: 'install'; locationId: string }
  | { type: 'cancelInstall' }
  | { type: 'signIn'; privateRepos: boolean }
  | { type: 'openDocs'; providerId: string }
  | { type: 'getCommands' }
  | { type: 'openCommandFile'; file: string }
  | { type: 'copyCommand'; command: string }
  | { type: 'openCommandsDocs' }
  | { type: 'getTeam' }
  | { type: 'saveTeam'; scope: TeamScope; config: TeamConfig }
  | { type: 'installTeamSkill'; scope: TeamScope }
  | { type: 'installTeamAgents'; scope: TeamScope; names: string[] }
  | { type: 'openTeamConfig'; scope: TeamScope }
  | { type: 'openAgent'; name: string; scope: TeamScope }
  | { type: 'copyAgentTeamsSnippet' }
  | { type: 'openTeamDocs'; topic: 'agent-teams' | 'subagents' };
