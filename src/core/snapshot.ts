import type { CustomizationItem } from './customizations';
import type { HookFile } from './hooks';
import { pathKey } from './paths';
import type { PluginComponents } from './plugin-inventory';
import type { SkillRecord } from './types';

/**
 * A snapshot of what the agents load (skills, instructions, rules, subagents,
 * commands, MCP servers, hooks, plugins), to compare before and after installing
 * something — a plugin, a harness, a script — and see exactly what it added.
 */
export type SnapshotKind = 'skill' | 'instructions' | 'rule' | 'agent' | 'command' | 'mcp' | 'hook' | 'plugin';

export interface SnapshotEntry {
  key: string;
  kind: SnapshotKind;
  label: string;
  path: string;
  agents: string[];
  /** MCP server name, for MCP entries. */
  name?: string;
  /** What can change while the key stays: the server command, the plugin version. */
  detail?: string;
}

export interface Snapshot {
  version: typeof SNAPSHOT_VERSION;
  takenAt: string;
  entries: SnapshotEntry[];
}

export interface SnapshotDiff {
  added: SnapshotEntry[];
  removed: SnapshotEntry[];
  changed: Array<{ before: SnapshotEntry; now: SnapshotEntry }>;
}

export interface SnapshotInput {
  skills: SkillRecord[];
  items: CustomizationItem[];
  hooks: HookFile[];
  plugins: PluginComponents[];
}

export const SNAPSHOT_VERSION = 1;
const LOCAL_SCOPE_SUFFIX = '#local';
const KINDS: ReadonlySet<string> = new Set<SnapshotKind>(['skill', 'instructions', 'rule', 'agent', 'command', 'mcp', 'hook', 'plugin']);

function mcpEntries(item: CustomizationItem): SnapshotEntry[] {
  // ~/.claude.json holds the user and the local scope: keep them apart.
  const fileKey = pathKey(item.path) + (item.note?.startsWith('Local') ? LOCAL_SCOPE_SUFFIX : '');
  return (item.servers ?? []).map((server) => ({
    key: `mcp:${fileKey}:${server.name}`,
    kind: 'mcp',
    label: server.name,
    path: item.path,
    agents: item.agents,
    name: server.name,
    detail: server.command ?? server.url,
  }));
}

function hookEntries(file: HookFile): SnapshotEntry[] {
  return file.hooks.map((hook) => {
    const what = hook.command ?? hook.url ?? hook.type;
    const label = hook.matcher ? `${hook.event} (${hook.matcher})` : hook.event;
    return { key: `hook:${pathKey(file.path)}:${hook.event}:${hook.matcher ?? ''}:${what}`, kind: 'hook', label, path: file.path, agents: file.agents, detail: what };
  });
}

export function buildSnapshot(input: SnapshotInput, takenAt = new Date().toISOString()): Snapshot {
  const entries: SnapshotEntry[] = [];
  for (const skill of input.skills) {
    entries.push({ key: `skill:${pathKey(skill.dir)}`, kind: 'skill', label: skill.name, path: skill.dir, agents: skill.visibleTo });
  }
  for (const item of input.items) {
    if (item.kind === 'mcp') entries.push(...mcpEntries(item));
    else entries.push({ key: `${item.kind}:${pathKey(item.path)}`, kind: item.kind, label: item.title, path: item.path, agents: item.agents });
  }
  for (const file of input.hooks) entries.push(...hookEntries(file));
  for (const plugin of input.plugins) {
    const detail = `${plugin.version ?? 'no version'}${plugin.enabled ? '' : ' (disabled)'}`;
    entries.push({ key: `plugin:${plugin.id}`, kind: 'plugin', label: plugin.name, path: plugin.installPath ?? '', agents: ['claude-code'], detail });
  }
  return { version: SNAPSHOT_VERSION, takenAt, entries: dedupeByKey(entries) };
}

function dedupeByKey(entries: SnapshotEntry[]): SnapshotEntry[] {
  const byKey = new Map<string, SnapshotEntry>();
  for (const entry of entries) if (!byKey.has(entry.key)) byKey.set(entry.key, entry);
  return [...byKey.values()];
}

export function diffSnapshots(before: Snapshot, now: Snapshot): SnapshotDiff {
  const beforeByKey = new Map(before.entries.map((entry) => [entry.key, entry]));
  const nowKeys = new Set(now.entries.map((entry) => entry.key));
  const added = now.entries.filter((entry) => !beforeByKey.has(entry.key));
  const removed = before.entries.filter((entry) => !nowKeys.has(entry.key));
  const changed = now.entries
    .filter((entry) => beforeByKey.has(entry.key) && beforeByKey.get(entry.key)!.detail !== entry.detail)
    .map((entry) => ({ before: beforeByKey.get(entry.key)!, now: entry }));
  return { added, removed, changed };
}

function isEntry(value: unknown): value is SnapshotEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry['key'] === 'string' && typeof entry['kind'] === 'string' && KINDS.has(entry['kind']) && typeof entry['label'] === 'string' && typeof entry['path'] === 'string' && Array.isArray(entry['agents']);
}

/** Reads a saved snapshot; undefined when it isn't one (other version, edited by hand…). */
export function parseSnapshot(json: string): Snapshot | undefined {
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const isSnapshot = parsed?.['version'] === SNAPSHOT_VERSION && typeof parsed['takenAt'] === 'string' && Array.isArray(parsed['entries']);
    if (!isSnapshot) return undefined;
    return { version: SNAPSHOT_VERSION, takenAt: parsed['takenAt'] as string, entries: (parsed['entries'] as unknown[]).filter(isEntry) };
  } catch {
    return undefined;
  }
}
