import * as path from 'node:path';
import { isPinned, runnerPackageIndex } from './audit';

/**
 * "Pin version" for an MCP server started by a package runner (npx, pnpm dlx, uvx…):
 * which package, where to ask for its latest version, and the arguments with it pinned.
 * Nothing is installed or run: the registry is only asked for a version number.
 */
export type PackageRegistry = 'npm' | 'pypi';

export interface PinTarget {
  registry: PackageRegistry;
  /** Package name without any version or tag. */
  name: string;
  /** Position in the server's `args` of the word to replace. */
  argIndex: number;
  /** `uvx --from pkg==1.2` takes a requirement; elsewhere `pkg@1.2`. */
  separator: '@' | '==';
}

const PYPI_RUNNERS = new Set(['uvx']);
/** npm names: optional @scope/, lowercase URL-safe characters (npm's own rules, simplified). */
const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
/** PyPI names (PEP 508), with optional extras: `pkg[extra]`. */
const PYPI_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?(\[[A-Za-z0-9,._-]+\])?$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,63}$/;
const REGISTRY_TIMEOUT_MS = 5000;

function stripVersion(spec: string, registry: PackageRegistry): string {
  if (registry === 'pypi') return spec.split(/==|@/)[0];
  const at = spec.lastIndexOf('@');
  return at > 0 ? spec.slice(0, at) : spec;
}

export function pinTarget(command: string, args: string[]): PinTarget | undefined {
  const words = [command, ...args];
  const index = runnerPackageIndex(words);
  if (index < 1 || isPinned(words[index])) return undefined;
  const registry: PackageRegistry = PYPI_RUNNERS.has(path.basename(command)) ? 'pypi' : 'npm';
  const name = stripVersion(words[index], registry);
  const validName = registry === 'npm' ? NPM_NAME.test(name) : PYPI_NAME.test(name);
  if (!validName) return undefined;
  const separator = registry === 'pypi' && words[index - 1] === '--from' ? '==' : '@';
  return { registry, name, argIndex: index - 1, separator };
}

export function isValidVersion(version: string): boolean {
  return VERSION.test(version);
}

export function pinnedArgs(args: string[], target: PinTarget, version: string): string[] {
  if (!isValidVersion(version)) throw new Error(`"${version}" is not a version number.`);
  const pinned = [...args];
  pinned[target.argIndex] = `${target.name}${target.separator}${version}`;
  return pinned;
}

export function registryUrl(target: PinTarget): string {
  const bareName = target.name.replace(/\[.*\]$/, '');
  if (target.registry === 'pypi') return `https://pypi.org/pypi/${encodeURIComponent(bareName)}/json`;
  return `https://registry.npmjs.org/${bareName.replace('/', '%2F')}/latest`;
}

/** The latest published version, or undefined (offline, unknown package, odd answer). */
export async function latestVersion(target: PinTarget, fetchJson: (url: string) => Promise<unknown> = defaultFetchJson): Promise<string | undefined> {
  try {
    const body = (await fetchJson(registryUrl(target))) as Record<string, unknown> | undefined;
    const info = target.registry === 'pypi' ? (body?.['info'] as Record<string, unknown> | undefined) : body;
    const version = info?.['version'];
    return typeof version === 'string' && isValidVersion(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

async function defaultFetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS), headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
