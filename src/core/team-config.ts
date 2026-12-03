/**
 * The team the /team skill runs with: the workflow's phases, the roles, and
 * the subagent that plays each role. Stored as JSON in `.claude/team.json`
 * (project) or `~/.claude/team.json` (user); the format is documented for
 * people in templates/team/skill/team-format.md.
 *
 * Pure module: no Node or VS Code imports, so the dashboard webview runs the
 * same validation as the extension host.
 */
import type { Issue } from './types';

export const TEAM_CONFIG_VERSION = 1;

export const TEAM_MODES = ['subagents', 'agent-team'] as const;
export type TeamMode = (typeof TEAM_MODES)[number];

/**
 * Model aliases a role may force. Claude Code docs (sub-agents → `model`,
 * checked 2026-12-02) also accept full model ids and `inherit` in agent
 * files; a role only overrides with an alias, or leaves the agent's choice.
 */
export const ROLE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const;
export type RoleModel = (typeof ROLE_MODELS)[number];

/** Values of a subagent's `color` field (Claude Code docs, sub-agents, checked 2026-12-02). */
export const AGENT_COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'cyan'] as const;

/** Phase fallbacks that are not role ids. */
export const LEAD_FALLBACK = 'lead';
export const SKIP_FALLBACK = 'skip';
const RESERVED_ROLE_IDS = new Set([LEAD_FALLBACK, SKIP_FALLBACK]);

/** Phase ids the /team skill has a built-in job for; any other id is a custom phase. */
export const BUILTIN_PHASES = ['brief', 'design', 'develop', 'test', 'review'] as const;

/** Environment variable that turns on Claude Code agent teams (docs: agent-teams, checked 2026-12-02). */
export const AGENT_TEAMS_ENV = 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS';
export type AgentTeamsState = 'enabled' | 'disabled' | 'unset' | 'unknown';

export const DEFAULT_MAX_FIX_LOOPS = 2;
export const MAX_FIX_LOOPS_LIMIT = 5;
const MAX_PHASES = 12;
const MAX_ROLES = 30;
const MAX_SKILLS_PER_ROLE = 10;
const MAX_TITLE_LENGTH = 80;
const MAX_INSTRUCTIONS_LENGTH = 4000;

/** Role and phase ids: same shape as Agent Skills names. */
export const TEAM_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** `architect`, or a plugin agent such as `agent-skills:test-engineer`. */
export const AGENT_REF_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*(:[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;
/** `senior-dev`, a plugin skill (`plugin:skill`) or a nested one (`apps/web:deploy`). */
const SKILL_REF_RE = /^[A-Za-z0-9][A-Za-z0-9_./-]*(:[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;

const KNOWN_TOP_LEVEL_KEYS = new Set(['version', 'mode', 'maxFixLoops', 'phases', 'roles']);

export interface TeamPhase {
  id: string;
  title: string;
  /** Stop for the user's approval after this phase. */
  gate: boolean;
  /** Who runs the phase when none of its roles is enabled: a role id, 'lead' or 'skip'. */
  fallback: string;
  instructions?: string;
}

export interface TeamRole {
  id: string;
  /** Used in the role's prompt: "You are the <title> of the team". */
  title: string;
  phase: string;
  enabled: boolean;
  /** Subagent name, or a plugin agent such as `agent-skills:test-engineer`. */
  agent: string;
  model?: RoleModel;
  skills?: string[];
}

export interface TeamConfig {
  version: typeof TEAM_CONFIG_VERSION;
  mode: TeamMode;
  maxFixLoops: number;
  phases: TeamPhase[];
  roles: TeamRole[];
}

export interface TeamParseResult {
  /** Only set when there are no errors; defaults are filled in. */
  config?: TeamConfig;
  issues: Issue[];
}

/** Must stay identical to templates/team/skill/default-team.json (a test checks it). */
const DEFAULT_TEAM: TeamConfig = {
  version: TEAM_CONFIG_VERSION,
  mode: 'subagents',
  maxFixLoops: DEFAULT_MAX_FIX_LOOPS,
  phases: [
    { id: 'brief', title: 'Brief', gate: true, fallback: LEAD_FALLBACK },
    { id: 'design', title: 'Design', gate: true, fallback: 'principal-dev' },
    { id: 'develop', title: 'Develop', gate: false, fallback: LEAD_FALLBACK },
    { id: 'test', title: 'Test', gate: false, fallback: LEAD_FALLBACK },
    { id: 'review', title: 'Review', gate: false, fallback: LEAD_FALLBACK },
  ],
  roles: [
    { id: 'architect', title: 'software architect', phase: 'design', enabled: true, agent: 'architect' },
    { id: 'ux-designer', title: 'UX/UI designer', phase: 'design', enabled: false, agent: 'ux-designer' },
    { id: 'principal-dev', title: 'principal developer', phase: 'develop', enabled: true, agent: 'principal-dev' },
    { id: 'qa', title: 'QA engineer', phase: 'test', enabled: true, agent: 'qa-engineer' },
    { id: 'reviewer', title: 'code reviewer', phase: 'review', enabled: true, agent: 'code-reviewer' },
    { id: 'security', title: 'security reviewer', phase: 'review', enabled: false, agent: 'security-reviewer' },
  ],
};

/** A fresh copy of the default team, safe to edit. */
export function defaultTeam(): TeamConfig {
  return cloneTeam(DEFAULT_TEAM);
}

export function cloneTeam(config: TeamConfig): TeamConfig {
  return JSON.parse(JSON.stringify(config)) as TeamConfig;
}

export function isPluginAgent(agent: string): boolean {
  return agent.includes(':');
}

export function parseTeamConfig(text: string): TeamParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { issues: [teamError('team-json', `team.json is not valid JSON: ${(error as Error).message}`)] };
  }
  return validateTeamConfig(raw);
}

/**
 * Checks an untrusted value (parsed JSON, or a draft from the webview) and
 * returns a normalized copy. Unknown or malformed values are reported, never
 * guessed; only missing optional fields get their documented defaults.
 */
export function validateTeamConfig(raw: unknown): TeamParseResult {
  if (!isPlainObject(raw)) return { issues: [teamError('team-shape', 'team.json must contain a JSON object.')] };
  const issues: Issue[] = [];

  for (const key of Object.keys(raw)) {
    if (!KNOWN_TOP_LEVEL_KEYS.has(key)) issues.push(teamWarning('team-unknown-field', `Unknown field "${key}" is ignored.`));
  }
  if (raw.version !== TEAM_CONFIG_VERSION) {
    issues.push(teamError('team-version', `"version" must be ${TEAM_CONFIG_VERSION}.`));
  }

  const mode = raw.mode ?? 'subagents';
  const isKnownMode = typeof mode === 'string' && (TEAM_MODES as readonly string[]).includes(mode);
  if (!isKnownMode) issues.push(teamError('team-mode', `"mode" must be one of: ${TEAM_MODES.join(', ')}.`));

  const maxFixLoops = raw.maxFixLoops ?? DEFAULT_MAX_FIX_LOOPS;
  const isValidLoopCount = typeof maxFixLoops === 'number' && Number.isInteger(maxFixLoops) && maxFixLoops >= 0 && maxFixLoops <= MAX_FIX_LOOPS_LIMIT;
  if (!isValidLoopCount) issues.push(teamError('team-fix-loops', `"maxFixLoops" must be a whole number from 0 to ${MAX_FIX_LOOPS_LIMIT}.`));

  const phases = validatePhases(raw.phases, issues);
  const roles = validateRoles(raw.roles, phases, issues);
  validateFallbacks(phases, roles, issues);
  reportEmptyCustomPhases(phases, issues);

  if (issues.some((issue) => issue.severity === 'error')) return { issues };
  const config: TeamConfig = {
    version: TEAM_CONFIG_VERSION,
    mode: mode as TeamMode,
    maxFixLoops: maxFixLoops as number,
    phases,
    roles,
  };
  return { config, issues };
}

function validatePhases(rawPhases: unknown, issues: Issue[]): TeamPhase[] {
  if (!Array.isArray(rawPhases) || rawPhases.length === 0) {
    issues.push(teamError('team-phases', '"phases" must be a non-empty list.'));
    return [];
  }
  if (rawPhases.length > MAX_PHASES) issues.push(teamError('team-phases', `At most ${MAX_PHASES} phases.`));
  const phases: TeamPhase[] = [];
  const seenIds = new Set<string>();
  rawPhases.forEach((rawPhase, index) => {
    const where = `phases[${index}]`;
    if (!isPlainObject(rawPhase)) {
      issues.push(teamError('team-phase', `${where} must be an object.`));
      return;
    }
    const id = rawPhase.id;
    if (typeof id !== 'string' || !TEAM_ID_RE.test(id)) {
      issues.push(teamError('team-phase-id', `${where}.id must use lowercase letters, digits and single hyphens.`));
      return;
    }
    if (seenIds.has(id)) issues.push(teamError('team-phase-duplicate', `Phase "${id}" appears twice.`));
    seenIds.add(id);
    const phase: TeamPhase = {
      id,
      title: readTitle(rawPhase.title, id, `Phase "${id}"`, issues),
      gate: readBoolean(rawPhase.gate, false, `Phase "${id}": "gate"`, issues),
      fallback: LEAD_FALLBACK,
    };
    if (rawPhase.fallback !== undefined) {
      if (typeof rawPhase.fallback === 'string' && rawPhase.fallback.trim() !== '') phase.fallback = rawPhase.fallback.trim();
      else issues.push(teamError('team-phase-fallback', `Phase "${id}": "fallback" must be a role id, "${LEAD_FALLBACK}" or "${SKIP_FALLBACK}".`));
    }
    const instructions = readOptionalText(rawPhase.instructions, MAX_INSTRUCTIONS_LENGTH, `Phase "${id}": "instructions"`, issues);
    if (instructions) phase.instructions = instructions;
    phases.push(phase);
  });
  return phases;
}

function validateRoles(rawRoles: unknown, phases: TeamPhase[], issues: Issue[]): TeamRole[] {
  if (rawRoles === undefined) return [];
  if (!Array.isArray(rawRoles)) {
    issues.push(teamError('team-roles', '"roles" must be a list.'));
    return [];
  }
  if (rawRoles.length > MAX_ROLES) issues.push(teamError('team-roles', `At most ${MAX_ROLES} roles.`));
  const phaseIds = new Set(phases.map((phase) => phase.id));
  const roles: TeamRole[] = [];
  const seenIds = new Set<string>();
  rawRoles.forEach((rawRole, index) => {
    const where = `roles[${index}]`;
    if (!isPlainObject(rawRole)) {
      issues.push(teamError('team-role', `${where} must be an object.`));
      return;
    }
    const id = rawRole.id;
    if (typeof id !== 'string' || !TEAM_ID_RE.test(id)) {
      issues.push(teamError('team-role-id', `${where}.id must use lowercase letters, digits and single hyphens.`));
      return;
    }
    if (RESERVED_ROLE_IDS.has(id)) issues.push(teamError('team-role-reserved', `"${id}" can't be a role id: it is reserved for phase fallbacks.`));
    if (seenIds.has(id)) issues.push(teamError('team-role-duplicate', `Role "${id}" appears twice.`));
    seenIds.add(id);

    const label = `Role "${id}"`;
    const phase = rawRole.phase;
    if (typeof phase !== 'string' || !phaseIds.has(phase)) {
      issues.push(teamError('team-role-phase', `${label}: "phase" must be the id of a phase in this file.`));
    }
    const agent = rawRole.agent;
    if (typeof agent !== 'string' || !AGENT_REF_RE.test(agent)) {
      issues.push(teamError('team-role-agent', `${label}: "agent" must be a subagent name such as "architect" or "plugin:agent".`));
    }
    const role: TeamRole = {
      id,
      title: readTitle(rawRole.title, id, label, issues),
      phase: typeof phase === 'string' ? phase : '',
      enabled: readBoolean(rawRole.enabled, true, `${label}: "enabled"`, issues),
      agent: typeof agent === 'string' ? agent : '',
    };
    if (rawRole.model !== undefined && rawRole.model !== null && rawRole.model !== '') {
      const isKnownModel = typeof rawRole.model === 'string' && (ROLE_MODELS as readonly string[]).includes(rawRole.model);
      if (isKnownModel) role.model = rawRole.model as RoleModel;
      else issues.push(teamError('team-role-model', `${label}: "model" must be one of: ${ROLE_MODELS.join(', ')}.`));
    }
    const skills = readSkills(rawRole.skills, label, issues);
    if (skills.length) role.skills = skills;
    roles.push(role);
  });
  return roles;
}

function readSkills(rawSkills: unknown, label: string, issues: Issue[]): string[] {
  if (rawSkills === undefined || rawSkills === null) return [];
  if (!Array.isArray(rawSkills)) {
    issues.push(teamError('team-role-skills', `${label}: "skills" must be a list of skill names.`));
    return [];
  }
  const skills: string[] = [];
  for (const skill of rawSkills) {
    if (typeof skill !== 'string' || !SKILL_REF_RE.test(skill)) {
      issues.push(teamError('team-role-skills', `${label}: "${String(skill)}" is not a valid skill name.`));
    } else if (!skills.includes(skill)) {
      skills.push(skill);
    }
  }
  if (skills.length > MAX_SKILLS_PER_ROLE) issues.push(teamError('team-role-skills', `${label}: at most ${MAX_SKILLS_PER_ROLE} skills.`));
  return skills;
}

function validateFallbacks(phases: TeamPhase[], roles: TeamRole[], issues: Issue[]): void {
  const rolesById = new Map(roles.map((role) => [role.id, role]));
  for (const phase of phases) {
    if (phase.fallback === LEAD_FALLBACK || phase.fallback === SKIP_FALLBACK) continue;
    const fallbackRole = rolesById.get(phase.fallback);
    if (!fallbackRole) {
      issues.push(teamError('team-phase-fallback', `Phase "${phase.id}": fallback "${phase.fallback}" is not a role in this file, "${LEAD_FALLBACK}" or "${SKIP_FALLBACK}".`));
    } else if (!fallbackRole.enabled) {
      issues.push(teamWarning('team-phase-fallback-off', `Phase "${phase.id}": its fallback "${phase.fallback}" is off, so the lead covers the phase when it has no enabled role.`));
    }
  }
}

function reportEmptyCustomPhases(phases: TeamPhase[], issues: Issue[]): void {
  const builtin = new Set<string>(BUILTIN_PHASES);
  for (const phase of phases) {
    if (!builtin.has(phase.id) && !phase.instructions) {
      issues.push(teamWarning('team-phase-instructions', `Custom phase "${phase.id}" has no "instructions": its roles won't know what to do.`));
    }
  }
}

/** Roles of a phase that will actually run, in file order. */
export function enabledRolesOf(config: TeamConfig, phaseId: string): TeamRole[] {
  return config.roles.filter((role) => role.phase === phaseId && role.enabled);
}

/** Who covers a phase: its enabled roles, or the fallback when there are none. */
export function phaseCoverage(config: TeamConfig, phase: TeamPhase): { kind: 'roles'; roles: TeamRole[] } | { kind: 'fallback'; fallback: string } {
  const roles = enabledRolesOf(config, phase.id);
  if (roles.length) return { kind: 'roles', roles };
  const fallbackRole = config.roles.find((role) => role.id === phase.fallback);
  const fallbackIsUsable = phase.fallback === LEAD_FALLBACK || phase.fallback === SKIP_FALLBACK || Boolean(fallbackRole?.enabled);
  return { kind: 'fallback', fallback: fallbackIsUsable ? phase.fallback : LEAD_FALLBACK };
}

/** One line per phase, for confirmations: "Design ✋: architect, ux-designer (off)". */
export function describeTeam(config: TeamConfig): string[] {
  const lines = [`Mode: ${config.mode} · fix loops: ${config.maxFixLoops}`];
  for (const phase of config.phases) {
    const roles = config.roles.filter((role) => role.phase === phase.id);
    const coverage = phaseCoverage(config, phase);
    const names = roles.map((role) => (role.enabled ? role.id : `${role.id} (off)`));
    if (coverage.kind === 'fallback') {
      const fallbackText = coverage.fallback === SKIP_FALLBACK ? 'skipped' : `${coverage.fallback} (fallback)`;
      names.push(fallbackText);
    }
    lines.push(`${phase.title}${phase.gate ? ' ✋' : ''}: ${names.join(', ')}`);
  }
  return lines;
}

/** Canonical JSON: fixed key order, optional fields only when set. */
export function serializeTeamConfig(config: TeamConfig): string {
  const ordered = {
    version: config.version,
    mode: config.mode,
    maxFixLoops: config.maxFixLoops,
    phases: config.phases.map((phase) => ({
      id: phase.id,
      title: phase.title,
      gate: phase.gate,
      fallback: phase.fallback,
      ...(phase.instructions ? { instructions: phase.instructions } : {}),
    })),
    roles: config.roles.map((role) => ({
      id: role.id,
      title: role.title,
      phase: role.phase,
      enabled: role.enabled,
      agent: role.agent,
      ...(role.model ? { model: role.model } : {}),
      ...(role.skills && role.skills.length ? { skills: role.skills } : {}),
    })),
  };
  return JSON.stringify(ordered, null, 2) + '\n';
}

function readTitle(rawTitle: unknown, fallback: string, label: string, issues: Issue[]): string {
  if (rawTitle === undefined || rawTitle === null || rawTitle === '') return fallback;
  if (typeof rawTitle !== 'string') {
    issues.push(teamError('team-title', `${label}: "title" must be text.`));
    return fallback;
  }
  const title = rawTitle.trim();
  if (title.length > MAX_TITLE_LENGTH) issues.push(teamError('team-title', `${label}: "title" is longer than ${MAX_TITLE_LENGTH} characters.`));
  return title || fallback;
}

function readBoolean(rawValue: unknown, fallback: boolean, label: string, issues: Issue[]): boolean {
  if (rawValue === undefined) return fallback;
  if (typeof rawValue !== 'boolean') {
    issues.push(teamError('team-boolean', `${label} must be true or false.`));
    return fallback;
  }
  return rawValue;
}

function readOptionalText(rawValue: unknown, maxLength: number, label: string, issues: Issue[]): string | undefined {
  if (rawValue === undefined || rawValue === null) return undefined;
  if (typeof rawValue !== 'string') {
    issues.push(teamError('team-text', `${label} must be text.`));
    return undefined;
  }
  if (rawValue.length > maxLength) issues.push(teamError('team-text', `${label} is longer than ${maxLength} characters.`));
  const text = rawValue.trim();
  return text || undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function teamError(code: string, message: string): Issue {
  return { severity: 'error', code, message };
}

function teamWarning(code: string, message: string): Issue {
  return { severity: 'warning', code, message };
}
