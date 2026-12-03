import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parseFrontmatter } from './frontmatter';
import { auditConfig, scanSkillFolder, type AuditFinding, type McpSource, type SkillScan } from './audit';
import { mapWithConcurrency } from './concurrency';
import { estimateContextCost, measureFiles, type AgentContextCost } from './context-cost';
import type { CustomizationItem } from './customizations';
import { parseHooksObject, readHooks, type HookFile, type HookScope } from './hooks';
import { PLUGINS_ROOT_ENV, scanClaudePlugins, type SettingsFile } from './plugin-commands';
import { inventoryPlugin, type PluginComponents } from './plugin-inventory';
import { buildSnapshot, type Snapshot } from './snapshot';
import type { DiscoveryResult, Scope, SkillRecord } from './types';

/** Everything the Audit tab and the CLI show, built from one scan. */
export interface AuditReport {
  plugins: PluginComponents[];
  hooks: HookFile[];
  findings: AuditFinding[];
  contextCost: AgentContextCost[];
  snapshot: Snapshot;
}

export interface AuditReportInput {
  discovery: DiscoveryResult;
  items: CustomizationItem[];
  /** Agents to estimate context for (the scanned providers). */
  agents: string[];
  codexHome?: string;
  copilotHome?: string;
  pluginsRoot?: string;
  /** Leave Claude Code plugins out (they are per user, not per project). */
  skipPlugins?: boolean;
  /** Portable paths for the snapshot (see SnapshotOptions.pathFor). */
  snapshotPath?: (file: string) => string;
}

const SKILL_SCAN_CONCURRENCY = 8;
const HOOK_SCOPE_OF_SKILL: Record<Scope, HookScope> = { workspace: 'project', global: 'user', admin: 'admin' };

/** Claude Code settings files that enable plugins, highest precedence first (local, project, user). */
export function claudeSettingsFiles(homeDir: string, workspaceFolder: string | undefined): SettingsFile[] {
  const files: SettingsFile[] = [];
  if (workspaceFolder) {
    files.push({ file: path.join(workspaceFolder, '.claude', 'settings.local.json'), scope: 'local' });
    files.push({ file: path.join(workspaceFolder, '.claude', 'settings.json'), scope: 'project' });
  }
  files.push({ file: path.join(homeDir, '.claude', 'settings.json'), scope: 'user' });
  return files;
}

/** Hooks a skill declares in its own frontmatter (Claude Code: active while the skill runs). */
export function skillFrontmatterHooks(skills: SkillRecord[]): HookFile[] {
  const files: HookFile[] = [];
  for (const skill of skills) {
    if (!skill.visibleTo.includes('claude-code') || skill.frontmatter['hooks'] === undefined) continue;
    const hooks = parseHooksObject({ hooks: skill.frontmatter['hooks'] });
    if (!hooks.length) continue;
    files.push({ path: skill.skillFile, scope: HOOK_SCOPE_OF_SKILL[skill.scope], agents: ['claude-code'], hooks, note: `Skill ${skill.name} (while it runs)` });
  }
  return files;
}

const FRONTMATTER_READ_BYTES = 64 * 1024;

async function readFrontmatterOf(file: string): Promise<Record<string, unknown>> {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return {};
  try {
    const buffer = Buffer.alloc(FRONTMATTER_READ_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, FRONTMATTER_READ_BYTES, 0);
    return parseFrontmatter(buffer.subarray(0, bytesRead).toString('utf8')).data;
  } catch {
    return {};
  } finally {
    await handle.close();
  }
}

/**
 * Hooks a Claude Code subagent declares in its frontmatter: same format as settings, active
 * only while that subagent runs (✅ code.claude.com/docs/en/hooks, 2026-12-03). Shown as
 * written; the docs say Claude Code runs a `Stop` hook there as `SubagentStop` (⚠️ summary).
 */
export async function subagentFrontmatterHooks(items: CustomizationItem[]): Promise<HookFile[]> {
  const files: HookFile[] = [];
  for (const item of items.filter((candidate) => candidate.kind === 'agent' && candidate.agents.includes('claude-code'))) {
    const frontmatter = await readFrontmatterOf(item.path);
    if (frontmatter['hooks'] === undefined) continue;
    const hooks = parseHooksObject({ hooks: frontmatter['hooks'] });
    if (!hooks.length) continue;
    files.push({ path: item.path, scope: item.scope, agents: ['claude-code'], hooks, note: `Subagent ${item.title} (while it runs)` });
  }
  return files;
}

function mcpSources(items: CustomizationItem[]): McpSource[] {
  return items.filter((item) => item.kind === 'mcp').map((item) => ({ path: item.path, agents: item.agents, servers: item.servers ?? [] }));
}

export async function buildAuditReport(input: AuditReportInput): Promise<AuditReport> {
  const { discovery, items } = input;
  const homeDir = discovery.context.homeDir;
  const workspaceFolder = discovery.context.workspaceFolders[0];
  const pluginsRoot = input.pluginsRoot || process.env[PLUGINS_ROOT_ENV] || path.join(homeDir, '.claude', 'plugins');

  const noPlugins = { plugins: [], issues: [] };
  const pluginScan = input.skipPlugins ? noPlugins : await scanClaudePlugins({ pluginsRoot, settingsFiles: claudeSettingsFiles(homeDir, workspaceFolder), workspaceFolder }).catch(() => noPlugins);
  const plugins = await Promise.all(pluginScan.plugins.map(inventoryPlugin));
  // Plugin hooks are shown under their plugin, not as loose files.
  const fileHooks = await readHooks({ homeDir, workspaceFolders: discovery.context.workspaceFolders, platform: discovery.context.platform, codexHome: input.codexHome, copilotHome: input.copilotHome });
  const hooks = [...fileHooks, ...skillFrontmatterHooks(discovery.skills), ...(await subagentFrontmatterHooks(items))];

  const scans = await mapWithConcurrency(discovery.skills, SKILL_SCAN_CONCURRENCY, async (skill) => [skill.id, await scanSkillFolder(skill).catch(() => undefined)] as const);
  const skillScans = new Map(scans.filter((entry): entry is readonly [string, SkillScan] => !!entry[1]));
  const findings = auditConfig({ mcp: mcpSources(items), hooks, plugins, skills: discovery.skills, skillScans });
  const contextCost = estimateContextCost(input.agents, discovery.skills, items, await measureFiles(items));
  const snapshot = buildSnapshot({ skills: discovery.skills, items, hooks: [...hooks, ...pluginHookFiles(plugins)], plugins }, { pathFor: input.snapshotPath });
  return { plugins, hooks, findings, contextCost, snapshot };
}

function pluginHookFiles(plugins: PluginComponents[]): HookFile[] {
  return plugins
    .filter((plugin) => plugin.enabled && plugin.installPath && plugin.hooks.length)
    .map((plugin) => ({ path: path.join(plugin.installPath!, 'hooks', 'hooks.json'), scope: 'plugin', agents: ['claude-code'], hooks: plugin.hooks, note: `Plugin ${plugin.name}` }));
}

const SEVERITY_LABEL: Record<string, string> = { high: 'HIGH', warning: 'warning', info: 'info' };

export interface ReportFormat {
  /** Shortens paths for display (e.g. with ~). */
  displayPath(file: string): string;
  agentName(id: string): string;
}

/** The findings and the context estimate as Markdown: for an issue, a PR comment or the CLI. */
export function formatReportMarkdown(report: Pick<AuditReport, 'findings' | 'contextCost'>, format: ReportFormat): string {
  const lines: string[] = ['## AI agent setup review', ''];
  if (!report.findings.length) lines.push('No findings.');
  for (const finding of report.findings) {
    const agents = finding.agents.map(format.agentName).join(', ');
    lines.push(`- **${SEVERITY_LABEL[finding.severity]}** · ${finding.subject} \`${finding.name}\` — ${finding.message}`);
    lines.push(`  ${format.displayPath(finding.path)}${agents ? ` · ${agents}` : ''}${finding.evidence ? ` · \`${finding.evidence}\`` : ''}`);
  }
  if (report.contextCost.length) {
    lines.push('', '### Loaded before you type (rough estimate, 4 characters ≈ 1 token)', '', '| Agent | Skills listed | Instruction files | ≈ tokens |', '| --- | --- | --- | --- |');
    for (const cost of report.contextCost) {
      lines.push(`| ${format.agentName(cost.agent)} | ${cost.skillCount} | ${cost.alwaysLoaded.length} | ${cost.estimatedTokens.toLocaleString('en-US')} |`);
    }
  }
  lines.push('', '_Made with AI Skills Manager. Read-only: nothing was run._');
  return lines.join('\n');
}
