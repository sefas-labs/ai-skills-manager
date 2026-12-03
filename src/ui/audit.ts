import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MASK } from '../core/customizations';
import type { AuditFinding } from '../core/audit';
import { buildAuditReport, formatReportMarkdown, type AuditReport } from '../core/audit-report';
import type { HookHandler } from '../core/hooks';
import { loadGitIgnore } from '../core/gitignore';
import { isPathInside, pathKey, tildify } from '../core/paths';
import { pluginMcpClashes } from '../core/plugin-inventory';
import { emptyReviewed, markReviewed, parseReviewed, splitReviewed, unmarkReviewed, type ReviewedList } from '../core/reviewed';
import { writeAtomically } from '../core/safeWrite';
import { diffSnapshots, parseSnapshot, type Snapshot, type SnapshotEntry } from '../core/snapshot';
import { applyUnify, planUnify, UNIFIED_FOLDER, type UnifyPlan } from '../core/unify';
import type { FindingAction, ViewAuditState, ViewFinding, ViewHook, ViewSnapshotEntry } from '../shared/protocol';
import { confirmAndUninstall } from './actions';
import { deleteCustomization, pinMcpVersion, removeMcp } from './editing';
import { log } from './log';
import type { SkillsService } from './service';

const SNAPSHOT_FILE = 'snapshot.json';
const REVIEWED_FILE = 'audit-reviewed.json';
/** Files bigger than this aren't searched for the line of a finding. */
const MAX_SEARCHED_BYTES = 1024 * 1024;
const NEEDLE_LENGTH = 40;
const MOVE_SKILLS = 'Move Skills';
const STATUS_MESSAGE_MS = 2500;
const DELETABLE_KINDS: ReadonlySet<string> = new Set(['rule', 'agent', 'command']);

function viewHook(hook: HookHandler): ViewHook {
  return { event: hook.event, matcher: hook.matcher, type: hook.type, command: hook.command, url: hook.url };
}

/**
 * Audit tab on the host side: security review, plugins, hooks, context estimate,
 * before/after snapshot and "one source of truth". Reading is free; every change
 * (undo, move) goes through the existing modals in editing.ts / actions.ts.
 */
export class AuditController {
  /** Files listed in the last state: the only ones the webview may ask to open. */
  private openable: string[] = [];
  private lastReport: AuditReport | undefined;
  private lastSnapshot: Snapshot | undefined;
  /** Findings in the last state, open first: what finding ids point to. */
  private shownFindings: AuditFinding[] = [];

  constructor(private readonly service: SkillsService) {}

  private get snapshotFile(): string {
    return path.join(this.service.storageDir, SNAPSHOT_FILE);
  }

  private get reviewedFile(): string {
    return path.join(this.service.storageDir, REVIEWED_FILE);
  }

  private async reviewedList(): Promise<ReviewedList> {
    const json = await fs.readFile(this.reviewedFile, 'utf8').catch(() => undefined);
    return (json && parseReviewed(json)) || emptyReviewed();
  }

  private async saveReviewed(list: ReviewedList): Promise<void> {
    await fs.mkdir(this.service.storageDir, { recursive: true });
    await writeAtomically(this.reviewedFile, JSON.stringify(list, null, 2));
  }

  /** The Claude Code plugin a finding sits in (its install folder), for "copy disable command". */
  private pluginIdFor(finding: AuditFinding): string | undefined {
    return this.lastReport?.plugins.find((plugin) => plugin.installPath && isPathInside(finding.path, plugin.installPath, true))?.id;
  }

  /** Index of the editable config file holding this MCP server, or -1. */
  private mcpItemIndex(finding: AuditFinding): number {
    return this.service.customizations.findIndex(
      (item) => item.kind === 'mcp' && item.path === finding.path && !!item.mcpFlavor && !item.readOnlyReason && !!item.servers?.some((server) => server.name === finding.name),
    );
  }

  private actionsFor(finding: AuditFinding): FindingAction[] {
    const actions: FindingAction[] = [];
    const inConfigFile = (finding.subject === 'mcp' || finding.subject === 'hook') && finding.origin !== 'plugin';
    if (finding.line || inConfigFile) actions.push('open-line');
    if (finding.scripts?.length) actions.push('show-scripts');
    if (finding.code === 'unpinned-package' && finding.subject === 'mcp' && this.mcpItemIndex(finding) >= 0) actions.push('pin-version');
    if (finding.origin === 'plugin' && this.pluginIdFor(finding)) actions.push('copy-disable-plugin');
    return actions;
  }

  private viewFinding(finding: AuditFinding, index: number): ViewFinding {
    return {
      id: String(index),
      fingerprint: finding.fingerprint,
      severity: finding.severity,
      originalSeverity: finding.originalSeverity,
      origin: finding.origin,
      code: finding.code,
      subject: finding.subject,
      name: finding.name,
      displayPath: this.display(finding.path),
      agents: finding.agents,
      message: finding.message,
      advice: finding.advice,
      evidence: finding.evidence,
      skillId: finding.skillId,
      openId: finding.subject === 'plugin' ? undefined : this.openId(finding.path),
      actions: this.actionsFor(finding),
    };
  }

  private home(): string {
    return this.service.current?.context.homeDir ?? '';
  }

  /** Project files relative to the workspace folder, the rest with ~: readable, and safe to paste in a PR. */
  private display(file: string): string {
    const workspace = this.service.current?.context.workspaceFolders[0];
    if (workspace && isPathInside(file, workspace)) return path.relative(workspace, file).split(path.sep).join('/');
    return tildify(file, this.home());
  }

  private openId(file: string | undefined): string | undefined {
    if (!file) return undefined;
    this.openable.push(file);
    return String(this.openable.length - 1);
  }

  private async report(): Promise<AuditReport | undefined> {
    const discovery = this.service.current ?? (await this.service.refresh());
    this.lastReport = await buildAuditReport({
      discovery,
      items: this.service.customizations,
      agents: discovery.providers.map((provider) => provider.id),
      codexHome: process.env.CODEX_HOME,
      copilotHome: process.env.COPILOT_HOME,
    });
    return this.lastReport;
  }

  private async savedSnapshot(): Promise<Snapshot | undefined> {
    const json = await fs.readFile(this.snapshotFile, 'utf8').catch(() => undefined);
    this.lastSnapshot = json ? parseSnapshot(json) : undefined;
    return this.lastSnapshot;
  }

  private async unifyPlan(): Promise<UnifyPlan | undefined> {
    const result = this.service.current;
    const workspace = result?.context.workspaceFolders[0];
    if (!result || !workspace) return undefined;
    const folders = result.locations.filter((location) => isPathInside(location.path, workspace, true)).map((location) => location.path);
    const gitIgnore = await loadGitIgnore(workspace, [...folders, path.join(workspace, UNIFIED_FOLDER)], this.home());
    return planUnify(workspace, result.skills, result.locations, process.platform, gitIgnore);
  }

  private undoKind(entry: SnapshotEntry): ViewSnapshotEntry['undo'] {
    if (entry.kind === 'skill') return 'remove-skill';
    if (DELETABLE_KINDS.has(entry.kind)) return 'move-file-to-backup';
    const item = entry.kind === 'mcp' ? this.service.customizations.find((candidate) => candidate.path === entry.path && candidate.mcpFlavor && !candidate.readOnlyReason) : undefined;
    return item ? 'remove-mcp-entry' : undefined;
  }

  private viewEntry(entry: SnapshotEntry, canUndo: boolean): ViewSnapshotEntry {
    return { key: entry.key, kind: entry.kind, label: entry.label, displayPath: entry.path ? this.display(entry.path) : '', agents: entry.agents, detail: entry.detail, undo: canUndo ? this.undoKind(entry) : undefined };
  }

  async state(): Promise<ViewAuditState | undefined> {
    const report = await this.report();
    if (!report) return undefined;
    const display = (file: string) => this.display(file);
    this.openable = [];
    const before = await this.savedSnapshot();
    const diff = before ? diffSnapshots(before, report.snapshot) : { added: [], removed: [], changed: [] };
    const ownClaudeServers = new Set(this.service.customizations.filter((item) => item.kind === 'mcp' && item.agents.includes('claude-code')).flatMap((item) => item.servers?.map((server) => server.name) ?? []));
    const sameName = pluginMcpClashes(report.plugins, ownClaudeServers);
    const plan = await this.unifyPlan();
    const split = splitReviewed(report.findings, await this.reviewedList());
    this.shownFindings = [...split.open, ...split.reviewed];

    return {
      builtAt: new Date().toISOString(),
      // Absolute paths stay here: the webview gets ~ paths and ids to open.
      findings: split.open.map((finding, index) => this.viewFinding(finding, index)),
      reviewed: split.reviewed.map((finding, index) => this.viewFinding(finding, split.open.length + index)),
      plugins: report.plugins.map(({ installPath, ...plugin }) => ({
        ...plugin,
        decidedBy: plugin.decidedBy && display(plugin.decidedBy),
        openId: this.openId(installPath ? path.join(installPath, '.claude-plugin', 'plugin.json') : undefined),
        hooks: plugin.hooks.map(viewHook),
        mcpServers: plugin.mcpServers.map((server) => ({ name: server.name, command: server.command, url: server.url })),
        sameNameServers: sameName.filter((clash) => clash.plugin === plugin.name).map((clash) => clash.server),
      })),
      hooks: report.hooks.map((file) => ({ id: this.openId(file.path)!, displayPath: display(file.path), scope: file.scope, agents: file.agents, note: file.note, unreadable: file.unreadable, hooks: file.hooks.map(viewHook) })),
      context: report.contextCost.map((cost) => ({
        ...cost,
        agentName: this.service.providerName(cost.agent),
        alwaysLoaded: cost.alwaysLoaded.map((line) => ({ label: line.label, displayPath: display(line.path), chars: line.chars })),
      })),
      snapshot: {
        takenAt: before?.takenAt,
        added: diff.added.map((entry) => this.viewEntry(entry, true)),
        removed: diff.removed.map((entry) => this.viewEntry(entry, false)),
        changed: diff.changed.map((change) => ({ before: this.viewEntry(change.before, false), now: this.viewEntry(change.now, false) })),
        current: report.snapshot.entries.length,
      },
      unify: plan && {
        moves: plan.moves.map((move) => ({ name: move.skill.name, from: move.from.label, linkBack: move.linkBack, becomesTracked: move.becomesTracked, agentsGained: move.agentsGained.map((agent) => this.service.providerName(agent)) })),
        skipped: plan.skipped.map((skip) => ({ name: skip.name, displayDir: display(skip.dir), reason: skip.reason })),
      },
    };
  }

  async openFile(id: string): Promise<void> {
    const file = this.openable[Number(id)];
    if (!file) return;
    const stat = await fs.stat(file).catch(() => null);
    // Opened as text, never run; folders are revealed in the OS file browser.
    if (stat?.isFile()) await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
    else if (stat) await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
  }

  async takeSnapshot(): Promise<void> {
    const report = this.lastReport ?? (await this.report());
    if (!report) return;
    await fs.mkdir(this.service.storageDir, { recursive: true });
    await writeAtomically(this.snapshotFile, JSON.stringify(report.snapshot, null, 2));
    log().info(`snapshot saved (${report.snapshot.entries.length} entries)`);
    vscode.window.setStatusBarMessage('Snapshot saved. Install what you want to try, then come back here.', STATUS_MESSAGE_MS);
  }

  async clearSnapshot(): Promise<void> {
    await fs.rm(this.snapshotFile, { force: true });
  }

  /** Undo one entry added since the snapshot, through the same confirmations as elsewhere. */
  async undo(key: string): Promise<boolean> {
    const report = this.lastReport;
    const before = this.lastSnapshot;
    if (!report || !before) return false;
    const entry = diffSnapshots(before, report.snapshot).added.find((candidate) => candidate.key === key);
    if (!entry) return false;
    const customizations = this.service.customizations;
    switch (this.undoKind(entry)) {
      case 'remove-skill': {
        const skill = this.service.current?.skills.find((candidate) => pathKey(candidate.dir) === pathKey(entry.path));
        return skill ? confirmAndUninstall(this.service, skill.id) : false;
      }
      case 'move-file-to-backup': {
        const index = customizations.findIndex((item) => item.kind === entry.kind && pathKey(item.path) === pathKey(entry.path));
        return index >= 0 ? deleteCustomization(this.service, String(index)) : false;
      }
      case 'remove-mcp-entry': {
        const index = customizations.findIndex((item) => item.kind === 'mcp' && item.path === entry.path && item.servers?.some((server) => server.name === entry.name));
        return index >= 0 ? removeMcp(this.service, String(index), entry.name!) : false;
      }
      default:
        if (entry.path) await vscode.window.showTextDocument(vscode.Uri.file(entry.path), { preview: true }).then(undefined, () => undefined);
        return false;
    }
  }

  async unify(): Promise<boolean> {
    const result = this.service.current;
    const plan = await this.unifyPlan();
    if (!result || !plan?.moves.length) {
      vscode.window.showInformationMessage('Nothing to move: the project’s skills are already in one place, or the rest need you first (see the list).');
      return false;
    }
    if (!vscode.workspace.isTrusted) {
      vscode.window.showWarningMessage('This workspace is not trusted (Restricted Mode): project skills can’t be moved.');
      return false;
    }
    const agentName = (id: string) => this.service.providerName(id);
    const lines = plan.moves.map((move) => {
      const link = move.linkBack ? ` (a link stays in ${move.from.label})` : '';
      const gained = move.agentsGained.length ? `; now also ${move.agentsGained.map(agentName).join(', ')}` : '';
      const tracked = move.becomesTracked ? `; ${move.from.label} is ignored by git and ${UNIFIED_FOLDER} isn’t, so it will show up as new files to commit` : '';
      return `• ${move.skill.name}: ${move.from.label} → ${UNIFIED_FOLDER}${link}${gained}${tracked}`;
    });
    const detail = [
      ...lines,
      '',
      'Each folder is copied first; the original goes to the backup folder. Links are relative, so they keep working in a clone of the repo (on macOS and Linux).',
      plan.skipped.length ? `\nLeft alone: ${plan.skipped.map((skip) => skip.name).join(', ')} (see the Audit tab for why).` : '',
    ].join('\n');
    const answer = await vscode.window.showWarningMessage(`Move ${plan.moves.length} project skill(s) to ${UNIFIED_FOLDER}?`, { modal: true, detail }, MOVE_SKILLS);
    if (answer !== MOVE_SKILLS) return false;
    const outcome = await applyUnify(plan, result.skills, { lock: this.service.lock, backupRoot: this.service.backupDir, stagingRoot: this.service.stagingDir });
    log().info(`unify: moved ${outcome.moved.join(', ') || 'nothing'}; failed ${outcome.failed.map((failure) => `${failure.name} (${failure.message})`).join(', ') || 'none'}`);
    await this.service.refresh();
    if (outcome.failed.length) {
      vscode.window.showErrorMessage(`Moved ${outcome.moved.length}; ${outcome.failed.length} failed: ${outcome.failed.map((failure) => `${failure.name}: ${failure.message}`).join(' · ')}`);
    } else {
      vscode.window.showInformationMessage(`Moved ${outcome.moved.length} skill(s) to ${UNIFIED_FOLDER}. Commit the new folder and links.`);
    }
    return outcome.moved.length > 0;
  }

  /** Runs one of a finding's actions. True when something was written (the state needs a refresh). */
  async runAction(id: string, action: FindingAction): Promise<boolean> {
    const finding = this.shownFindings[Number(id)];
    if (!finding || !this.actionsFor(finding).includes(action)) return false;
    switch (action) {
      case 'open-line':
        await this.openAtLine(finding);
        return false;
      case 'show-scripts':
        await this.pickScript(finding);
        return false;
      case 'pin-version':
        return pinMcpVersion(this.service, String(this.mcpItemIndex(finding)), finding.name);
      case 'copy-disable-plugin': {
        // ✅ `claude plugin disable [plugin]` (Claude Code CLI help, 2026-12-03).
        const command = `claude plugin disable ${this.pluginIdFor(finding)}`;
        await vscode.env.clipboard.writeText(command);
        vscode.window.setStatusBarMessage(`Copied: ${command}`, STATUS_MESSAGE_MS);
        return false;
      }
    }
  }

  private async openAtLine(finding: AuditFinding): Promise<void> {
    const file = finding.file ?? finding.path;
    const line = finding.line ?? (await lineOf(file, finding.evidence, finding.name));
    const position = new vscode.Position(Math.max(0, (line ?? 1) - 1), 0);
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true, selection: new vscode.Range(position, position) }).then(undefined, () => undefined);
  }

  private async pickScript(finding: AuditFinding): Promise<void> {
    const picked = await vscode.window.showQuickPick(finding.scripts ?? [], { title: `Scripts in ${finding.name}`, placeHolder: 'Opens it as text; nothing runs' });
    if (!picked) return;
    const file = path.join(finding.path, picked);
    if (!isPathInside(file, finding.path)) return;
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true }).then(undefined, () => undefined);
  }

  async markReviewed(ids: string[]): Promise<void> {
    const findings = ids.map((id) => this.shownFindings[Number(id)]).filter((finding): finding is AuditFinding => !!finding);
    if (!findings.length) return;
    await this.saveReviewed(markReviewed(await this.reviewedList(), findings, (file) => this.display(file)));
  }

  async unmarkReviewed(fingerprint: string): Promise<void> {
    await this.saveReviewed(unmarkReviewed(await this.reviewedList(), fingerprint));
  }

  async copyReport(): Promise<void> {
    const report = this.lastReport ?? (await this.report());
    if (!report) return;
    const split = splitReviewed(report.findings, await this.reviewedList());
    const markdown = formatReportMarkdown({ ...report, findings: split.open, reviewedCount: split.reviewed.length }, { displayPath: (file) => this.display(file), agentName: (id) => this.service.providerName(id) });
    await vscode.env.clipboard.writeText(markdown);
    vscode.window.setStatusBarMessage('Copied the review as Markdown.', STATUS_MESSAGE_MS);
  }
}

/** The line where a config entry starts: found by its command (up to a masked secret) or its name. */
export async function lineOf(file: string, evidence: string | undefined, name: string): Promise<number | undefined> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile() || stat.size > MAX_SEARCHED_BYTES) return undefined;
  const lines = (await fs.readFile(file, 'utf8').catch(() => '')).split('\n');
  const needles = [evidence?.split(MASK)[0].trim().slice(0, NEEDLE_LENGTH), `"${name}"`, name].filter((needle): needle is string => !!needle);
  for (const needle of needles) {
    const index = lines.findIndex((line) => line.includes(needle));
    if (index >= 0) return index + 1;
  }
  return undefined;
}
