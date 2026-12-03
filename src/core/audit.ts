import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MASK, type McpServerInfo } from './customizations';
import type { HookFile, HookHandler } from './hooks';
import { inspectContent, SCRIPT_FILE } from './inspector';
import type { PluginComponents } from './plugin-inventory';
import type { ProviderId, ResolvedLocation, SkillRecord } from './types';

/**
 * Read-only security review of what the agents load: MCP servers, hooks, skills and
 * Claude Code plugins. Heuristics, not a guarantee: each finding says what to look at.
 * Nothing is run; skill folders are only listed and SKILL.md read as text.
 */
export type AuditSeverity = 'high' | 'warning' | 'info';
export type AuditSubject = 'mcp' | 'hook' | 'skill' | 'plugin';
/**
 * Where it comes from. 'yours': your own files and skills (and third-party skills you put
 * there). 'plugin': a plugin you installed. 'provided': shipped with an agent, synced from
 * claude.ai or deployed by your organization — you didn't choose each file and can't edit it.
 */
export type FindingOrigin = 'yours' | 'plugin' | 'provided';

export interface AuditFinding {
  severity: AuditSeverity;
  code: string;
  subject: AuditSubject;
  /** Server name, hook event, skill or plugin name. */
  name: string;
  /** File or folder it was found in. */
  path: string;
  agents: ProviderId[];
  message: string;
  /** The masked command, URL or file that triggered it. */
  evidence?: string;
  skillId?: string;
  origin: FindingOrigin;
  /** Set when the origin lowered the severity ('provided'): what it would be in your own files. */
  originalSeverity?: AuditSeverity;
  /** What to do about it, in one or two sentences. */
  advice: string;
  /** The file to open for it (SKILL.md for skill text) and the line, when known. */
  file?: string;
  line?: number;
  /** All scripts of the skill, for 'contains-code'. */
  scripts?: string[];
  /**
   * Same finding, same content → same fingerprint; any change to the file, command or
   * scripts gives a new one, so a finding marked as reviewed comes back when it changes.
   */
  fingerprint: string;
}

export interface McpSource {
  path: string;
  agents: ProviderId[];
  servers: McpServerInfo[];
  origin?: FindingOrigin;
}

export interface AuditInput {
  mcp: McpSource[];
  hooks: HookFile[];
  plugins: PluginComponents[];
  skills: SkillRecord[];
  /** Per skill id, from scanSkillFolders(). */
  skillScans: Map<string, SkillScan>;
  /** To tell plugin and built-in skills from yours. */
  locations?: ResolvedLocation[];
  /** How paths enter fingerprints (portable in the CLI, so a reviewed list works on any machine). */
  pathFor?: (file: string) => string;
}

export interface SkillScan {
  scripts: string[];
  /** Findings of the install review on SKILL.md (hidden characters, override text…). */
  contentFindings: Array<{ severity: AuditSeverity; code: string; message: string; excerpt?: string; line?: number }>;
  /** SKILL.md and every script (name and content, up to a size): changes when any of them does. */
  contentHash: string;
}

/** Findings that stay as they are even in files an agent ships: they are never a display detail. */
const ALWAYS_SERIOUS: ReadonlySet<string> = new Set(['hidden-unicode', 'secret-exfiltration', 'obfuscated-exec', 'destructive-command']);
const FINGERPRINT_LENGTH = 16;

const ADVICE: Record<string, string> = {
  'remote-script': 'Download the script once, read it, and run that checked copy instead of whatever the URL serves today.',
  'unpinned-package': 'Pin a version (name@1.2.3 for npx, name==1.2.3 for uvx). Update it on purpose, after reading the release.',
  'secret-in-command': 'Move the secret to an environment variable (the server’s env) and rotate it if the file is shared or committed.',
  'plain-http': 'Use https://, or a server on this machine.',
  'contains-code': 'Read the scripts once (Show scripts). If they do what the skill says, mark it as reviewed.',
  'plugin-bin': 'Check what the programs do. Disable the plugin if you don’t use it.',
  'html-comment': 'Read the comment at that line: the agent sees it, you don’t when the file is rendered.',
  'kept-from-user': 'Read the line: hiding ids or links is fine, hiding what the agent did is not.',
  'binary': 'Remove it unless you know what it is.',
};
const SKILL_TEXT_ADVICE = 'Read SKILL.md at that line. If you don’t trust it, remove the skill or disable the plugin it comes from.';

export function adviceFor(code: string, subject: AuditSubject): string {
  return ADVICE[code] ?? (subject === 'skill' ? SKILL_TEXT_ADVICE : 'Open the file and check that entry.');
}

export function fingerprintOf(parts: Array<string | number | undefined>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, FINGERPRINT_LENGTH);
}

/** `curl … | sh`, `wget -O- … | bash`, `irm … | iex`: runs whatever the URL serves. */
const REMOTE_SCRIPT_PIPE = /\b(curl|wget)\b[^|\n]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b|\b(irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b[^|\n]*\|\s*(iex|Invoke-Expression)\b/i;
/** Package runners that download a package on every start. */
const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'uvx']);
const RUNNER_SUBCOMMANDS: Record<string, string> = { pnpm: 'dlx', yarn: 'dlx', npm: 'exec' };
/** Flags whose next word is the package (`npx -p pkg cmd`, `uvx --from pkg cmd`). */
const PACKAGE_FLAGS = new Set(['-p', '--package', '--from']);
/** `name@1.2.3`, `@scope/name@^1`, `name==1.2` (uvx). `@latest` and `@next` are not pins. */
const PINNED_VERSION = /^(@[^/]+\/)?[^@=\s]+(@|==)(?!latest$|next$)[\w.^~<>=*-]+$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0']);
const MAX_SCANNED_FILES = 300;
const MAX_SCAN_DEPTH = 5;
const MAX_SKILL_MD_BYTES = 256 * 1024;
const MAX_HASHED_SCRIPT_BYTES = 512 * 1024;
const SEVERITY_ORDER: Record<AuditSeverity, number> = { high: 0, warning: 1, info: 2 };
const MAX_LISTED_SCRIPTS = 5;
/** Owner, group or other may execute it. */
const EXECUTE_BITS = 0o111;

/** Index of the package word in `[program, ...args]` for a package runner, else -1. */
export function runnerPackageIndex(words: string[]): number {
  const program = path.basename(words[0] ?? '');
  let index = 1;
  if (RUNNER_SUBCOMMANDS[program]) {
    if (words[1] !== RUNNER_SUBCOMMANDS[program]) return -1;
    index = 2;
  } else if (!PACKAGE_RUNNERS.has(program)) {
    return -1;
  }
  for (; index < words.length; index++) {
    const word = words[index];
    if (PACKAGE_FLAGS.has(word)) return index + 1 < words.length ? index + 1 : -1;
    if (word === '--') continue;
    if (!word.startsWith('-')) return index;
  }
  return -1;
}

/** The package a runner fetches (`npx -y @scope/pkg@1 --flag` → `@scope/pkg@1`), else undefined. */
export function runnerPackage(command: string): string | undefined {
  const words = command.trim().split(/\s+/);
  const index = runnerPackageIndex(words);
  return index >= 0 ? words[index] : undefined;
}

export function isPinned(packageSpec: string): boolean {
  return PINNED_VERSION.test(packageSpec);
}

/** http:// to anything but this machine. */
export function isPlainRemoteHttp(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' && !LOCAL_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

type Draft = Omit<AuditFinding, 'advice' | 'fingerprint'>;
type DraftBase = Pick<Draft, 'subject' | 'name' | 'path' | 'agents' | 'origin'>;

function commandFindings(command: string, base: DraftBase, runsOn: string): Draft[] {
  const findings: Draft[] = [];
  if (REMOTE_SCRIPT_PIPE.test(command)) {
    findings.push({ ...base, severity: 'high', code: 'remote-script', message: `Downloads a script and runs it ${runsOn}: whoever controls that URL controls what runs.`, evidence: command });
  }
  const packageSpec = runnerPackage(command);
  if (packageSpec && !isPinned(packageSpec)) {
    findings.push({
      ...base,
      severity: 'warning',
      code: 'unpinned-package',
      message: `Fetches the newest "${packageSpec}" ${runsOn}: a bad release would run without you noticing. Pin a version (name@1.2.3).`,
      evidence: command,
    });
  }
  if (command.includes(MASK)) {
    findings.push({ ...base, severity: 'high', code: 'secret-in-command', message: 'A secret is written in the command itself (masked here). Move it to an environment variable.', evidence: command });
  }
  return findings;
}

function mcpFindings(source: McpSource): Draft[] {
  const findings: Draft[] = [];
  for (const server of source.servers) {
    const base: DraftBase = { subject: 'mcp', name: server.name, path: source.path, agents: source.agents, origin: source.origin ?? 'yours' };
    if (server.command) findings.push(...commandFindings(server.command, base, 'each time the agent starts this server'));
    const alreadyFlaggedInCommand = !!server.command?.includes(MASK);
    if ((server.maskedArgs ?? 0) > 0 && !alreadyFlaggedInCommand) {
      findings.push({ ...base, severity: 'high', code: 'secret-in-command', message: 'A secret is written in the server entry (masked here). Move it to an environment variable.', evidence: server.url });
    }
    if (server.url && isPlainRemoteHttp(server.url)) {
      findings.push({ ...base, severity: 'warning', code: 'plain-http', message: 'Talks to a remote server over plain http://: anyone on the network can read or change the traffic.', evidence: server.url });
    }
  }
  return findings;
}

function hookFindings(file: { path: string; agents: ProviderId[]; origin: FindingOrigin }, hook: HookHandler): Draft[] {
  const base: DraftBase = { subject: 'hook', name: hook.matcher ? `${hook.event} (${hook.matcher})` : hook.event, path: file.path, agents: file.agents, origin: file.origin };
  const findings = hook.command ? commandFindings(hook.command, base, `on every ${hook.event}`) : [];
  if (hook.url && isPlainRemoteHttp(hook.url)) {
    findings.push({ ...base, severity: 'warning', code: 'plain-http', message: 'Sends hook data to a remote server over plain http://.', evidence: hook.url });
  }
  return findings;
}

function skillFindings(skill: SkillRecord, scan: SkillScan | undefined, origin: FindingOrigin): Draft[] {
  if (!scan) return [];
  const base: DraftBase = { subject: 'skill', name: skill.name, path: skill.dir, agents: skill.visibleTo, origin };
  const findings: Draft[] = scan.contentFindings.map((finding) => ({
    ...base,
    skillId: skill.id,
    severity: finding.severity,
    code: finding.code,
    message: `SKILL.md${finding.line ? ` line ${finding.line}` : ''}: ${finding.message}`,
    evidence: finding.excerpt,
    file: skill.skillFile,
    line: finding.line,
  }));
  if (scan.scripts.length) {
    const listed = scan.scripts.slice(0, MAX_LISTED_SCRIPTS).join(', ');
    const more = scan.scripts.length > MAX_LISTED_SCRIPTS ? ` (+${scan.scripts.length - MAX_LISTED_SCRIPTS} more)` : '';
    findings.push({
      ...base,
      skillId: skill.id,
      severity: 'info',
      code: 'contains-code',
      message: `Contains ${scan.scripts.length} script(s) the agent may run when it uses this skill. Read them if you didn't write them.`,
      evidence: listed + more,
      scripts: scan.scripts,
    });
  }
  return findings;
}

function pluginFindings(plugin: PluginComponents): Draft[] {
  if (!plugin.enabled || !plugin.binFiles.length) return [];
  return [
    {
      severity: 'info',
      code: 'plugin-bin',
      subject: 'plugin',
      name: plugin.name,
      path: plugin.installPath ?? plugin.id,
      agents: ['claude-code'],
      origin: 'plugin',
      message: `Adds ${plugin.binFiles.length} program(s) to the PATH of Claude Code's Bash tool.`,
      evidence: plugin.binFiles.slice(0, MAX_LISTED_SCRIPTS).join(', '),
    },
  ];
}

/** Where a skill comes from, from the folder it was found in. */
export function skillOrigin(skill: SkillRecord, location: ResolvedLocation | undefined): FindingOrigin {
  if (location?.origin === 'plugin') return 'plugin';
  const isProvided = location?.origin === 'built-in' || skill.managed !== undefined || skill.scope === 'admin';
  return isProvided ? 'provided' : 'yours';
}

function hookFileOrigin(file: HookFile): FindingOrigin {
  if (file.scope === 'plugin') return 'plugin';
  return file.scope === 'admin' ? 'provided' : 'yours';
}

/** Files an agent ships keep only the serious findings at their level; the rest become info. */
function capForOrigin(draft: Draft): Draft {
  const lowered = draft.origin === 'provided' && draft.severity !== 'info' && !ALWAYS_SERIOUS.has(draft.code);
  return lowered ? { ...draft, severity: 'info', originalSeverity: draft.severity } : draft;
}

export function auditConfig(input: AuditInput): AuditFinding[] {
  const drafts: Draft[] = [];
  for (const source of input.mcp) drafts.push(...mcpFindings(source));
  for (const file of input.hooks) for (const hook of file.hooks) drafts.push(...hookFindings({ ...file, origin: hookFileOrigin(file) }, hook));
  for (const plugin of input.plugins.filter((candidate) => candidate.enabled)) {
    const pluginSource = { path: plugin.installPath ?? plugin.id, agents: ['claude-code'], origin: 'plugin' as const };
    drafts.push(...mcpFindings({ ...pluginSource, servers: plugin.mcpServers }));
    for (const hook of plugin.hooks) drafts.push(...hookFindings(pluginSource, hook));
    drafts.push(...pluginFindings(plugin));
  }
  const locationById = new Map((input.locations ?? []).map((location) => [location.id, location]));
  for (const skill of input.skills) drafts.push(...skillFindings(skill, input.skillScans.get(skill.id), skillOrigin(skill, locationById.get(skill.locationId))));

  const pathFor = input.pathFor ?? ((file: string) => file);
  const contentHashOf = (draft: Draft) => (draft.skillId ? input.skillScans.get(draft.skillId)?.contentHash : undefined);
  return drafts
    .map(capForOrigin)
    .map((draft) => ({
      ...draft,
      advice: adviceFor(draft.code, draft.subject),
      fingerprint: fingerprintOf([draft.code, draft.subject, draft.name, pathFor(draft.path), draft.evidence, contentHashOf(draft)]),
    }))
    .sort((first, second) => SEVERITY_ORDER[first.severity] - SEVERITY_ORDER[second.severity] || first.name.localeCompare(second.name));
}

/** Lists one skill folder (bounded, links not followed) and reads its SKILL.md as text. */
export async function scanSkillFolder(skill: SkillRecord): Promise<SkillScan> {
  const scripts: string[] = [];
  let filesSeen = 0;
  const walk = async (dir: string, relativeDir: string, depth: number): Promise<void> => {
    if (depth > MAX_SCAN_DEPTH) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (filesSeen >= MAX_SCANNED_FILES || entry.name.startsWith('.')) continue;
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, relativePath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      filesSeen++;
      const mode = (await fs.stat(fullPath).catch(() => null))?.mode ?? 0;
      const isExecutable = (mode & EXECUTE_BITS) !== 0;
      if (SCRIPT_FILE.test(entry.name) || isExecutable) scripts.push(relativePath);
    }
  };
  await walk(skill.realDir, '', 0);

  // The same review as before installing: hidden characters, override text, download-and-run…
  const skillMd = await readHead(skill.skillFile, MAX_SKILL_MD_BYTES);
  const contentFindings = inspectContent('SKILL.md', skillMd).map((finding) => ({ ...finding, severity: finding.severity as AuditSeverity }));
  const sortedScripts = scripts.sort();
  const hash = createHash('sha256').update(skillMd);
  for (const script of sortedScripts) hash.update(`\0${script}\0`).update(await readHead(path.join(skill.realDir, script), MAX_HASHED_SCRIPT_BYTES));
  const contentHash = hash.digest('hex');
  return { scripts: sortedScripts, contentFindings, contentHash };
}

async function readHead(file: string, maxBytes: number): Promise<Uint8Array> {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return new Uint8Array();
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
