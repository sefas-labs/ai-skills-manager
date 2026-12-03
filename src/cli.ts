/*
 * Command line: the same read-only review as the Audit tab, for a terminal or CI.
 *   ai-skills-manager check [folder] [--project-only] [--fail-on high|warning|info|none] [--baseline file] [--json]
 *   ai-skills-manager snapshot [folder] [--project-only] [--out file]
 *   ai-skills-manager accept [folder] --reviewed file   (marks every current finding as reviewed)
 * Nothing is run: no skill, hook, script or MCP server. Exit codes: 0 fine,
 * 1 findings at or above --fail-on or changes against the baseline, 2 usage error.
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AuditFinding, AuditSeverity } from './core/audit';
import { buildAuditReport, formatReportMarkdown, type AuditReport } from './core/audit-report';
import { readCustomizations } from './core/customizations';
import { discover, readClaudeSyncBucket } from './core/discovery';
import { isPathInside } from './core/paths';
import { PLUGINS_ROOT_ENV } from './core/plugin-commands';
import { BUILTIN_PROVIDERS } from './core/providers';
import { emptyReviewed, markReviewed, parseReviewed, splitReviewed, type ReviewedList } from './core/reviewed';
import { diffSnapshots, parseSnapshot, type Snapshot, type SnapshotDiff } from './core/snapshot';

declare const __VERSION__: string;

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  cwd: string;
  home: string;
  env: NodeJS.ProcessEnv;
}

type FailOn = AuditSeverity | 'none';

export interface CliOptions {
  command: 'check' | 'snapshot' | 'accept' | 'help' | 'version';
  folder: string;
  projectOnly: boolean;
  failOn: FailOn;
  json: boolean;
  baseline?: string;
  out?: string;
  reviewed?: string;
}

export const EXIT_OK = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;
const SEVERITY_RANK: Record<AuditSeverity, number> = { high: 0, warning: 1, info: 2 };
const FAIL_ON_VALUES: readonly FailOn[] = ['high', 'warning', 'info', 'none'];
const COMMANDS = new Set(['check', 'snapshot', 'accept']);
const AGENT_NAMES: Record<string, string> = Object.fromEntries(BUILTIN_PROVIDERS.map((provider) => [provider.id, provider.displayName]));
const HOME_PREFIX = '~/';

export const USAGE = `Usage:
  ai-skills-manager check [folder] [options]     Review what AI agents load here (read-only)
  ai-skills-manager snapshot [folder] [--out f]  Save what they load, to compare later with --baseline
  ai-skills-manager accept [folder] --reviewed f Mark every current finding as reviewed in file f

Options:
  --project-only        Only the project's files (skip ~/.claude, ~/.cursor, plugins…): use it in CI
  --fail-on <level>     Exit 1 on findings at this level or above: high (default), warning, info, none
  --baseline <file>     Compare with a saved snapshot; exit 1 if anything was added, removed or changed
  --reviewed <file>     Findings reviewed before (made by "accept"): hidden while their files don't change
  --json                Machine-readable output
  --out <file>          snapshot: write to this file instead of standard output
  -h, --help            This help
  -v, --version         Version

Covers Claude Code, Cursor, Codex and GitHub Copilot. Nothing is executed.`;

export class UsageError extends Error {}

export function parseArgs(argv: string[], cwd: string): CliOptions {
  const options: CliOptions = { command: 'check', folder: cwd, projectOnly: false, failOn: 'high', json: false };
  const positional: string[] = [];
  const valueOf = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value.`);
    return value;
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    switch (argument) {
      case '-h':
      case '--help':
        return { ...options, command: 'help' };
      case '-v':
      case '--version':
        return { ...options, command: 'version' };
      case '--project-only':
        options.projectOnly = true;
        break;
      case '--json':
        options.json = true;
        break;
      case '--fail-on': {
        const level = valueOf(argument, index++) as FailOn;
        if (!FAIL_ON_VALUES.includes(level)) throw new UsageError(`--fail-on must be one of ${FAIL_ON_VALUES.join(', ')}.`);
        options.failOn = level;
        break;
      }
      case '--baseline':
        options.baseline = path.resolve(cwd, valueOf(argument, index++));
        break;
      case '--out':
        options.out = path.resolve(cwd, valueOf(argument, index++));
        break;
      case '--reviewed':
        options.reviewed = path.resolve(cwd, valueOf(argument, index++));
        break;
      default:
        if (argument.startsWith('-')) throw new UsageError(`Unknown option ${argument}.`);
        positional.push(argument);
    }
  }
  if (positional.length && COMMANDS.has(positional[0])) options.command = positional.shift() as CliOptions['command'];
  if (positional.length > 1) throw new UsageError(`Expected one folder, got: ${positional.join(' ')}.`);
  if (positional.length) options.folder = path.resolve(cwd, positional[0]);
  if (options.command === 'accept' && !options.reviewed) throw new UsageError('accept needs --reviewed <file>.');
  return options;
}

/** Project files relative to the folder, the rest with ~: the same on every machine. */
export function portablePath(file: string, folder: string, home: string): string {
  const toPosix = (relativePath: string) => relativePath.split(path.sep).join('/');
  if (isPathInside(file, folder, true)) return toPosix(path.relative(folder, file)) || '.';
  if (home && isPathInside(file, home)) return HOME_PREFIX + toPosix(path.relative(home, file));
  return toPosix(file);
}

const isProjectPath = (portable: string) => !portable.startsWith(HOME_PREFIX) && !path.isAbsolute(portable);

export function failingFindings(findings: AuditFinding[], failOn: FailOn): AuditFinding[] {
  if (failOn === 'none') return [];
  return findings.filter((finding) => SEVERITY_RANK[finding.severity] <= SEVERITY_RANK[failOn]);
}

async function buildReport(options: CliOptions, io: CliIo): Promise<AuditReport> {
  const folder = options.folder;
  const home = io.home;
  const pluginsRoot = io.env[PLUGINS_ROOT_ENV] || path.join(home, '.claude', 'plugins');
  const context = {
    homeDir: home,
    workspaceFolders: [folder],
    platform: process.platform,
    claudeSyncBucket: options.projectOnly ? undefined : await readClaudeSyncBucket(home),
  };
  const discovery = await discover(context, BUILTIN_PROVIDERS, {
    monorepo: { parents: true, nested: true },
    plugins: options.projectOnly ? undefined : { pluginsRoot },
  });
  let items = await readCustomizations({ homeDir: home, workspaceFolders: [folder], platform: process.platform, codexHome: io.env['CODEX_HOME'] });
  const inProject = (file: string) => isPathInside(file, folder, true);
  if (options.projectOnly) {
    discovery.skills = discovery.skills.filter((skill) => skill.scope === 'workspace');
    items = items.filter((item) => inProject(item.path));
  }
  const report = await buildAuditReport({
    discovery,
    items,
    agents: BUILTIN_PROVIDERS.map((provider) => provider.id),
    codexHome: io.env['CODEX_HOME'],
    copilotHome: io.env['COPILOT_HOME'],
    pluginsRoot,
    skipPlugins: options.projectOnly,
    snapshotPath: (file) => portablePath(file, folder, home),
  });
  if (!options.projectOnly) return report;
  return {
    ...report,
    plugins: [],
    hooks: report.hooks.filter((file) => inProject(file.path)),
    findings: report.findings.filter((finding) => inProject(finding.path)),
    snapshot: { ...report.snapshot, entries: report.snapshot.entries.filter((entry) => isProjectPath(entry.path)) },
  };
}

function formatDiff(diff: SnapshotDiff, baselineFile: string): string {
  const total = diff.added.length + diff.removed.length + diff.changed.length;
  if (!total) return `\n### Compared with ${baselineFile}\n\nNo changes.`;
  const lines = [`\n### Compared with ${baselineFile}: ${total} change(s)`, ''];
  for (const entry of diff.added) lines.push(`- **added** ${entry.kind} \`${entry.label}\` — ${entry.path}${entry.detail ? ` · \`${entry.detail}\`` : ''}`);
  for (const change of diff.changed) lines.push(`- **changed** ${change.now.kind} \`${change.now.label}\` — \`${change.before.detail ?? ''}\` → \`${change.now.detail ?? ''}\``);
  for (const entry of diff.removed) lines.push(`- **removed** ${entry.kind} \`${entry.label}\` — ${entry.path}`);
  return lines.join('\n');
}

async function readBaseline(file: string): Promise<Snapshot> {
  const json = await fs.readFile(file, 'utf8').catch(() => {
    throw new UsageError(`Can't read the baseline ${file}.`);
  });
  const snapshot = parseSnapshot(json);
  if (!snapshot) throw new UsageError(`${file} is not a snapshot made by "ai-skills-manager snapshot".`);
  return snapshot;
}

/** The reviewed list; a missing file is an empty list (accept creates it), anything else unreadable is an error. */
async function readReviewed(file: string, missingIsEmpty: boolean): Promise<ReviewedList> {
  const json = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (missingIsEmpty && error.code === 'ENOENT') return undefined;
    throw new UsageError(`Can't read the reviewed list ${file}.`);
  });
  if (json === undefined) return emptyReviewed();
  const list = parseReviewed(json);
  if (!list) throw new UsageError(`${file} is not a reviewed list made by "ai-skills-manager accept".`);
  return list;
}

async function runCheck(options: CliOptions, io: CliIo): Promise<number> {
  const baseline = options.baseline ? await readBaseline(options.baseline) : undefined;
  const reviewedList = options.reviewed ? await readReviewed(options.reviewed, false) : undefined;
  const fullReport = await buildReport(options, io);
  const split = splitReviewed(fullReport.findings, reviewedList);
  const report = { ...fullReport, findings: split.open };
  const diff = baseline ? diffSnapshots(baseline, report.snapshot) : undefined;
  const failing = failingFindings(report.findings, options.failOn);
  const changed = !!diff && diff.added.length + diff.removed.length + diff.changed.length > 0;
  const display = (file: string) => portablePath(file, options.folder, io.home);

  if (options.json) {
    const findings = report.findings.map((finding) => ({ ...finding, path: display(finding.path) }));
    const contextCost = report.contextCost.map((cost) => ({ ...cost, alwaysLoaded: cost.alwaysLoaded.map((line) => ({ ...line, path: display(line.path) })) }));
    io.out(JSON.stringify({ findings, reviewed: split.reviewed.length, contextCost, baseline: diff, failing: failing.length }, null, 2));
  } else {
    io.out(formatReportMarkdown({ ...report, reviewedCount: split.reviewed.length }, { displayPath: display, agentName: (id) => AGENT_NAMES[id] ?? id }));
    if (diff) io.out(formatDiff(diff, path.basename(options.baseline!)));
    if (failing.length) io.err(`\n${failing.length} finding(s) at "${options.failOn}" or above.`);
  }
  return failing.length || changed ? EXIT_FINDINGS : EXIT_OK;
}

async function runSnapshot(options: CliOptions, io: CliIo): Promise<number> {
  const report = await buildReport(options, io);
  const json = JSON.stringify(report.snapshot, null, 2) + '\n';
  if (!options.out) {
    io.out(json.trimEnd());
    return EXIT_OK;
  }
  await fs.mkdir(path.dirname(options.out), { recursive: true });
  await fs.writeFile(options.out, json);
  io.err(`Saved ${report.snapshot.entries.length} entries to ${options.out}.`);
  return EXIT_OK;
}

async function runAccept(options: CliOptions, io: CliIo): Promise<number> {
  const file = options.reviewed!;
  const list = await readReviewed(file, true);
  const report = await buildReport(options, io);
  const updated = markReviewed(list, report.findings, (finding) => portablePath(finding, options.folder, io.home));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(updated, null, 2) + '\n');
  const added = updated.reviewed.length - list.reviewed.length;
  io.err(`Marked ${added} finding(s) as reviewed in ${file} (${updated.reviewed.length} in all). Read them first: this hides them while their files don't change.`);
  return EXIT_OK;
}

export async function main(argv: string[], io: CliIo): Promise<number> {
  try {
    const options = parseArgs(argv, io.cwd);
    const folderStat = await fs.stat(options.folder).catch(() => null);
    switch (options.command) {
      case 'help':
        io.out(USAGE);
        return EXIT_OK;
      case 'version':
        io.out(typeof __VERSION__ === 'string' ? __VERSION__ : 'dev');
        return EXIT_OK;
    }
    if (!folderStat?.isDirectory()) throw new UsageError(`${options.folder} is not a folder.`);
    switch (options.command) {
      case 'snapshot':
        return await runSnapshot(options, io);
      case 'accept':
        return await runAccept(options, io);
      default:
        return await runCheck(options, io);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\n\n${USAGE}`);
      return EXIT_USAGE;
    }
    io.err(`Unexpected error: ${(error as Error).message}`);
    return EXIT_USAGE;
  }
}

if (require.main === module) {
  const io: CliIo = { out: (text) => console.log(text), err: (text) => console.error(text), cwd: process.cwd(), home: os.homedir(), env: process.env };
  main(process.argv.slice(2), io).then((code) => {
    process.exitCode = code;
  });
}
