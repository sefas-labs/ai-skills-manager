import type { AuditFinding } from './audit';

/**
 * Findings you looked at and accepted. Kept by fingerprint: when the file, command or
 * scripts change, the fingerprint changes and the finding shows up again. The extension
 * keeps one list per user (its storage); the CLI reads a file you can commit (--reviewed).
 */
export interface ReviewedEntry {
  fingerprint: string;
  code: string;
  subject: AuditFinding['subject'];
  name: string;
  /** For people reading the file; matching uses the fingerprint only. */
  path: string;
  reviewedAt: string;
}

export interface ReviewedList {
  version: typeof REVIEWED_VERSION;
  reviewed: ReviewedEntry[];
}

export const REVIEWED_VERSION = 1;

export function emptyReviewed(): ReviewedList {
  return { version: REVIEWED_VERSION, reviewed: [] };
}

function isEntry(value: unknown): value is ReviewedEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry['fingerprint'] === 'string' && typeof entry['code'] === 'string' && typeof entry['name'] === 'string';
}

/** undefined when the text isn't a reviewed list (other version, hand-edited into something else). */
export function parseReviewed(json: string): ReviewedList | undefined {
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (parsed?.['version'] !== REVIEWED_VERSION || !Array.isArray(parsed['reviewed'])) return undefined;
    return { version: REVIEWED_VERSION, reviewed: (parsed['reviewed'] as unknown[]).filter(isEntry) };
  } catch {
    return undefined;
  }
}

export function markReviewed(list: ReviewedList, findings: AuditFinding[], pathFor: (file: string) => string, now = new Date().toISOString()): ReviewedList {
  const known = new Set(list.reviewed.map((entry) => entry.fingerprint));
  const added = findings
    .filter((finding) => !known.has(finding.fingerprint))
    .map((finding) => ({ fingerprint: finding.fingerprint, code: finding.code, subject: finding.subject, name: finding.name, path: pathFor(finding.path), reviewedAt: now }));
  const unique = new Map([...list.reviewed, ...added].map((entry) => [entry.fingerprint, entry]));
  return { version: REVIEWED_VERSION, reviewed: [...unique.values()] };
}

export function unmarkReviewed(list: ReviewedList, fingerprint: string): ReviewedList {
  return { version: REVIEWED_VERSION, reviewed: list.reviewed.filter((entry) => entry.fingerprint !== fingerprint) };
}

/** Splits findings into the ones still open and the ones reviewed (same fingerprint). */
export function splitReviewed(findings: AuditFinding[], list: ReviewedList | undefined): { open: AuditFinding[]; reviewed: AuditFinding[] } {
  const fingerprints = new Set(list?.reviewed.map((entry) => entry.fingerprint) ?? []);
  return { open: findings.filter((finding) => !fingerprints.has(finding.fingerprint)), reviewed: findings.filter((finding) => fingerprints.has(finding.fingerprint)) };
}
