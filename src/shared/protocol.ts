/**
 * Messages between the extension host and the dashboard webview.
 * Only plain JSON crosses this boundary; no tokens or secrets ever do.
 */
import type { AgentCommandAgent, AgentCommandScope, AgentCommandSource } from '../core/agent-commands';
import type { CommandSource } from '../core/commands';
import type { Finding } from '../core/inspector';
import type { AgentTeamsState, TeamConfig } from '../core/team-config';
import type { Issue, ProviderSummary, ResolvedLocation, Scope } from '../core/types';
import type { UpdateStatus } from '../core/updates';
import type { AgentDetection } from '../core/agents';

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
  /** Cursor, Codex and Copilot: what you type to run a skill or a saved prompt. */
  agents: ViewAgentCommands[];
}

export interface ViewAgentCommand {
  command: string;
  source: AgentCommandSource;
  scope: AgentCommandScope;
  description?: string;
  argumentHint?: string;
  modelInvocable: boolean;
  deprecated?: string;
  file?: string;
  displayFile?: string;
  skillId?: string;
  /** Other entries with the same command, shortened with ~. */
  sameNameAs: string[];
  issues: Issue[];
}

export interface ViewAgentCommands {
  agent: AgentCommandAgent;
  agentName: string;
  /** False when the agent is left out of `skillsManager.providers`: its skills aren't listed. */
  scanned: boolean;
  commands: ViewAgentCommand[];
  notTypeable: ViewAgentCommand[];
  /** Folders read for command or prompt files, shortened with ~. */
  folders: string[];
}

export interface ViewHook {
  event: string;
  matcher?: string;
  type: string;
  command?: string;
  url?: string;
}

export interface ViewHookFile {
  /** Index into the host's list of openable files. */
  id: string;
  displayPath: string;
  scope: 'project' | 'local' | 'user' | 'admin' | 'plugin';
  agents: string[];
  note?: string;
  unreadable?: string;
  hooks: ViewHook[];
}

export interface ViewPlugin {
  id: string;
  name: string;
  version?: string;
  enabled: boolean;
  decidedBy?: string;
  openId?: string;
  skills: string[];
  commands: string[];
  agents: string[];
  hooks: ViewHook[];
  mcpServers: Array<{ name: string; command?: string; url?: string }>;
  binFiles: string[];
  notes: string[];
  /** Its MCP server names that are also in your own config files for Claude Code. */
  sameNameServers: string[];
}

export type FindingAction = 'open-line' | 'show-scripts' | 'pin-version' | 'copy-disable-plugin';

export interface ViewFinding {
  /** Index into the host's list of findings shown: what actions and "reviewed" refer to. */
  id: string;
  fingerprint: string;
  severity: 'high' | 'warning' | 'info';
  /** What it would be in your own files, when the origin lowered it. */
  originalSeverity?: 'high' | 'warning' | 'info';
  origin: 'yours' | 'plugin' | 'provided';
  code: string;
  subject: 'mcp' | 'hook' | 'skill' | 'plugin';
  name: string;
  displayPath: string;
  agents: string[];
  message: string;
  advice: string;
  evidence?: string;
  skillId?: string;
  openId?: string;
  actions: FindingAction[];
}

export interface ViewContextCost {
  agent: string;
  agentName: string;
  skillCount: number;
  skillChars: number;
  skillsLeftOut: number;
  alwaysLoaded: Array<{ label: string; displayPath: string; chars: number }>;
  onDemand: { count: number; chars: number };
  mcpServers: number;
  totalChars: number;
  estimatedTokens: number;
  limits: string[];
}

export interface ViewSnapshotEntry {
  key: string;
  kind: 'skill' | 'instructions' | 'rule' | 'agent' | 'command' | 'mcp' | 'hook' | 'plugin';
  label: string;
  displayPath: string;
  agents: string[];
  detail?: string;
  /** What Undo does for an added entry; absent when it can only be opened. */
  undo?: 'remove-skill' | 'move-file-to-backup' | 'remove-mcp-entry';
}

export interface ViewSnapshotState {
  takenAt?: string;
  added: ViewSnapshotEntry[];
  removed: ViewSnapshotEntry[];
  changed: Array<{ before: ViewSnapshotEntry; now: ViewSnapshotEntry }>;
  /** Entries in the current scan, for the "nothing changed" message. */
  current: number;
}

export interface ViewUnifyPlan {
  moves: Array<{ name: string; from: string; linkBack: boolean; agentsGained: string[]; /** Ignored by git where it is, not in .agents/skills. */ becomesTracked?: boolean }>;
  skipped: Array<{ name: string; displayDir: string; reason: string }>;
}

export interface ViewAuditState {
  builtAt: string;
  /** Still open. */
  findings: ViewFinding[];
  /** Marked as reviewed and unchanged since. */
  reviewed: ViewFinding[];
  plugins: ViewPlugin[];
  hooks: ViewHookFile[];
  context: ViewContextCost[];
  snapshot: ViewSnapshotState;
  /** Absent without a workspace folder (or when no agent reads .agents/skills). */
  unify?: ViewUnifyPlan;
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
  /** Managed sub-folder it lives in (e.g. 'synced' for claude.ai). */
  managed?: string;
  /** Invoked as `<namespace>:<name>` (Claude Code plugin skills). */
  namespace?: string;
  /** Category folder (skills/<group>/<skill>) — only Cursor finds it. */
  group?: string;
  /** Per-agent switches (each agent's own mechanism). */
  toggles?: {
    claude?: { value: 'on' | 'name-only' | 'user-invocable-only' | 'off'; from?: 'user' | 'project' | 'local' };
    codex?: { enabled: boolean };
    modelInvocation: boolean;
    userInvocable: boolean;
  };
  /** Content fingerprint (only when another folder has the same name). */
  contentId?: string;
  source?: { url: string; ref: string; commit: string; installedAt: string };
  sourceHint?: string;
  /** Where update information comes from, when the skill is tracked. */
  tracked?: 'lock' | 'gh-skill';
  /** Automatic fixes available for its issues. */
  fixes: Array<{ id: string; codes: string[]; label: string; detail: string }>;
  update?: { status: UpdateStatus; remoteCommit?: string; message?: string; checkedAt: string };
  skillMdLines: number;
}

export interface ViewCatalogSource {
  id: string;
  title: string;
  blurb: string;
}

export interface ViewCatalogSkill {
  sourceId: string;
  owner: string;
  repo: string;
  dir: string;
  name: string;
  description?: string;
  url: string;
  /** Already on this machine: from the same GitHub folder, or only a skill with the same name. */
  installed?: 'same-source' | 'same-name';
  installedIn: string[];
}

export interface ViewMerge {
  id: string;
  name: string;
  scope: Scope;
  verdict: 'remove-redundant' | 'unify-versions' | 'expected';
  identical: boolean;
  seenTwiceBy: string[];
  stillTwiceBy: string[];
  keep: string[];
  remove: string[];
  copies: Array<{
    skillId: string;
    displayDir: string;
    locationLabel: string;
    readers: string[];
    writable: boolean;
    version: number;
    modifiedAt?: string;
    changedFiles: number;
  }>;
}

export interface ViewCustomization {
  id: string;
  kind: 'instructions' | 'rule' | 'agent' | 'command' | 'mcp';
  displayPath: string;
  scope: 'project' | 'user' | 'local' | 'admin';
  agents: string[];
  title: string;
  description?: string;
  note?: string;
  servers?: Array<{ name: string; transport: string; command?: string; url?: string; envKeys: string[]; headerKeys: string[]; enabled: boolean }>;
  /** MCP files the extension can edit (entry format); 'codex' also supports enable/disable. */
  mcpFlavor?: string;
  readOnlyReason?: string;
  /** Rules, subagents and commands can be moved to the backup folder. */
  deletable?: boolean;
}

export interface ViewState {
  scannedAt: string;
  /** Build of the extension host; the webview compares it with its own. */
  buildId?: string;
  /** The editor we run in and the agent built into it (cursor / copilot). */
  host: { appName: string; agentId?: string };
  /** Which agents look installed on this machine, with the evidence found. */
  agents: Record<string, AgentDetection>;
  /** Duplicate skills that can be merged (same name, same scope). */
  merges: ViewMerge[];
  /** Instructions, rules, subagents, commands and MCP servers per agent (read-only). */
  customizations?: { items: ViewCustomization[]; mcpDuplicates: Array<{ agent: string; name: string; files: string[] }> };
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
  | { type: 'focus'; tab?: 'overview' | 'skills' | 'commands' | 'install' | 'team' | 'audit'; skillId?: string; url?: string; autoInspect?: boolean }
  | { type: 'audit'; audit: ViewAuditState }
  | { type: 'commands'; commands: ViewCommandsState }
  | { type: 'team'; team: ViewTeamState }
  | { type: 'teamSaved'; scope: TeamScope }
  | { type: 'detail'; detail: ViewSkillDetail }
  | { type: 'inspection'; inspection: ViewInspection }
  | { type: 'staged'; staged: ViewStaged[] }
  | { type: 'installed'; names: string[]; locationLabel: string }
  | { type: 'installCancelled' }
  | { type: 'busy'; op: string; busy: boolean }
  | { type: 'catalogSources'; sources: ViewCatalogSource[] }
  | { type: 'catalogSkills'; sourceId: string; skills: ViewCatalogSkill[]; truncated: boolean }
  | { type: 'catalogResults'; query: string; skills: ViewCatalogSkill[] }
  | { type: 'error'; op: string; message: string; code?: string };

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'reloadWindow' }
  | { type: 'clientError'; message: string }
  | { type: 'refresh' }
  | { type: 'getDetail'; skillId: string }
  | { type: 'openSkillFile'; skillId: string; rel?: string }
  | { type: 'reveal'; skillId: string }
  | { type: 'copyPath'; skillId: string }
  | { type: 'uninstall'; skillId: string }
  | { type: 'copyMove'; skillId: string }
  | { type: 'removeDuplicates' }
  | { type: 'addToProject'; skillId: string }
  | { type: 'copyTo'; skillId: string; locationId: string }
  | { type: 'chooseCopy'; skillId: string }
  | { type: 'checkUpdates' }
  | { type: 'catalogList'; sourceId: string; force?: boolean }
  | { type: 'catalogSearch'; query: string }
  | { type: 'openUrl'; url: string }
  | { type: 'archiveSynced'; bucket: string }
  | { type: 'openCustomization'; id: string }
  | { type: 'newCustomization'; kind: 'rule' | 'agent' | 'command' }
  | { type: 'deleteCustomization'; id: string }
  | { type: 'mcpAdd' }
  | { type: 'mcpRemove'; id: string; name: string }
  | { type: 'mcpEdit'; id: string; name: string }
  | { type: 'mcpToggle'; id: string; name: string; enabled: boolean }
  | { type: 'setToggle'; skillId: string; agent: 'claude'; value: 'on' | 'name-only' | 'user-invocable-only' | 'off' }
  | { type: 'setToggle'; skillId: string; agent: 'codex'; enabled: boolean }
  | { type: 'setToggle'; skillId: string; agent: 'frontmatter'; mode: 'auto' | 'manual' | 'off' }
  | { type: 'merge'; suggestionId: string; action: 'apply' | 'compare' | 'unify'; skillId?: string }
  | { type: 'fix'; skillId: string; fixId?: string }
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
  | { type: 'getAudit' }
  | { type: 'openAuditFile'; id: string }
  | { type: 'takeSnapshot' }
  | { type: 'clearSnapshot' }
  | { type: 'undoSnapshotEntry'; key: string }
  | { type: 'unifySkills' }
  | { type: 'copyAuditReport' }
  | { type: 'findingAction'; id: string; action: FindingAction }
  | { type: 'markReviewed'; ids: string[] }
  | { type: 'unmarkReviewed'; fingerprint: string }
  | { type: 'getTeam' }
  | { type: 'saveTeam'; scope: TeamScope; config: TeamConfig }
  | { type: 'installTeamSkill'; scope: TeamScope }
  | { type: 'installTeamAgents'; scope: TeamScope; names: string[] }
  | { type: 'openTeamConfig'; scope: TeamScope }
  | { type: 'openAgent'; name: string; scope: TeamScope }
  | { type: 'copyAgentTeamsSnippet' }
  | { type: 'openTeamDocs'; topic: 'agent-teams' | 'subagents' };
