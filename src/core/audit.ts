import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MASK, type McpServerInfo } from './customizations';
import type { HookFile, HookHandler } from './hooks';
import { inspectContent, SCRIPT_FILE } from './inspector';
import type { PluginComponents } from './plugin-inventory';
import type { ProviderId, SkillRecord } from './types';

/**
 * Read-only security review of what the agents load: MCP servers, hooks, skills and
 * Claude Code plugins. Heuristics, not a guarantee: each finding says what to look at.
 * Nothing is run; skill folders are only listed and SKILL.md read as text.
 */
export type AuditSeverity = 'high' | 'warning' | 'info';
export type AuditSubject = 'mcp' | 'hook' | 'skill' | 'plugin';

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
}

export interface McpSource {
  path: string;
  agents: ProviderId[];
  servers: McpServerInfo[];
}

export interface AuditInput {
  mcp: McpSource[];
  hooks: HookFile[];
  plugins: PluginComponents[];
  skills: SkillRecord[];
  /** Per skill id, from scanSkillFolders(). */
  skillScans: Map<string, SkillScan>;
}

export interface SkillScan {
  scripts: string[];
  /** Findings of the install review on SKILL.md (hidden characters, override text…). */
  contentFindings: Array<{ severity: AuditSeverity; code: string; message: string; excerpt?: string; line?: number }>;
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
const SEVERITY_ORDER: Record<AuditSeverity, number> = { high: 0, warning: 1, info: 2 };
const MAX_LISTED_SCRIPTS = 5;
/** Owner, group or other may execute it. */
const EXECUTE_BITS = 0o111;

/** The package a runner fetches (`npx -y @scope/pkg@1 --flag` → `@scope/pkg@1`), else undefined. */
export function runnerPackage(command: string): string | undefined {
  const words = command.trim().split(/\s+/);
  const program = path.basename(words[0] ?? '');
  let index = 1;
  if (RUNNER_SUBCOMMANDS[program]) {
    if (words[1] !== RUNNER_SUBCOMMANDS[program]) return undefined;
    index = 2;
  } else if (!PACKAGE_RUNNERS.has(program)) {
    return undefined;
  }
  for (; index < words.length; index++) {
    const word = words[index];
    if (PACKAGE_FLAGS.has(word)) return words[index + 1];
    if (word === '--') continue;
    if (!word.startsWith('-')) return word;
  }
  return undefined;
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

function commandFindings(command: string, base: Omit<AuditFinding, 'severity' | 'code' | 'message' | 'evidence'>, runsOn: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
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

function mcpFindings(source: McpSource): AuditFinding[] {
  const findings: AuditFinding[] = [];
  for (const server of source.servers) {
    const base = { subject: 'mcp' as const, name: server.name, path: source.path, agents: source.agents };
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

function hookFindings(file: { path: string; agents: ProviderId[] }, hook: HookHandler): AuditFinding[] {
  const base = { subject: 'hook' as const, name: hook.matcher ? `${hook.event} (${hook.matcher})` : hook.event, path: file.path, agents: file.agents };
  const findings = hook.command ? commandFindings(hook.command, base, `on every ${hook.event}`) : [];
  if (hook.url && isPlainRemoteHttp(hook.url)) {
    findings.push({ ...base, severity: 'warning', code: 'plain-http', message: 'Sends hook data to a remote server over plain http://.', evidence: hook.url });
  }
  return findings;
}

function skillFindings(skill: SkillRecord, scan: SkillScan | undefined): AuditFinding[] {
  if (!scan) return [];
  const base = { subject: 'skill' as const, name: skill.name, path: skill.dir, agents: skill.visibleTo, skillId: skill.id };
  const findings: AuditFinding[] = scan.contentFindings.map((finding) => ({
    ...base,
    severity: finding.severity,
    code: finding.code,
    message: `SKILL.md${finding.line ? ` line ${finding.line}` : ''}: ${finding.message}`,
    evidence: finding.excerpt,
  }));
  if (scan.scripts.length) {
    const listed = scan.scripts.slice(0, MAX_LISTED_SCRIPTS).join(', ');
    const more = scan.scripts.length > MAX_LISTED_SCRIPTS ? ` (+${scan.scripts.length - MAX_LISTED_SCRIPTS} more)` : '';
    findings.push({ ...base, severity: 'info', code: 'contains-code', message: `Contains ${scan.scripts.length} script(s) the agent may run when it uses this skill. Read them if you didn't write them.`, evidence: listed + more });
  }
  return findings;
}

function pluginFindings(plugin: PluginComponents): AuditFinding[] {
  if (!plugin.enabled || !plugin.binFiles.length) return [];
  return [
    {
      severity: 'info',
      code: 'plugin-bin',
      subject: 'plugin',
      name: plugin.name,
      path: plugin.installPath ?? plugin.id,
      agents: ['claude-code'],
      message: `Adds ${plugin.binFiles.length} program(s) to the PATH of Claude Code's Bash tool.`,
      evidence: plugin.binFiles.slice(0, MAX_LISTED_SCRIPTS).join(', '),
    },
  ];
}

export function auditConfig(input: AuditInput): AuditFinding[] {
  const findings: AuditFinding[] = [];
  for (const source of input.mcp) findings.push(...mcpFindings(source));
  for (const file of input.hooks) for (const hook of file.hooks) findings.push(...hookFindings(file, hook));
  for (const plugin of input.plugins.filter((candidate) => candidate.enabled)) {
    const pluginSource = { path: plugin.installPath ?? plugin.id, agents: ['claude-code'] };
    findings.push(...mcpFindings({ ...pluginSource, servers: plugin.mcpServers }));
    for (const hook of plugin.hooks) findings.push(...hookFindings(pluginSource, hook));
    findings.push(...pluginFindings(plugin));
  }
  for (const skill of input.skills) findings.push(...skillFindings(skill, input.skillScans.get(skill.id)));
  return findings.sort((first, second) => SEVERITY_ORDER[first.severity] - SEVERITY_ORDER[second.severity] || first.name.localeCompare(second.name));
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
  const contentFindings = inspectContent('SKILL.md', await readHead(skill.skillFile, MAX_SKILL_MD_BYTES)).map((finding) => ({ ...finding, severity: finding.severity as AuditSeverity }));
  return { scripts: scripts.sort(), contentFindings };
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
