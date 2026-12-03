import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { findRepoRoot } from './monorepo';
import { isPathInside } from './paths';

/**
 * Is a folder ignored by git? Read from the ignore files themselves, without running
 * git: a repository's config can make git start programs (core.fsmonitor…), and this
 * extension never runs anything from a repository.
 *
 * Rules ✅ git-scm.com/docs/gitignore (checked 2026-12-03): blank lines and `#` comments;
 * `!` re-includes, but never below an excluded folder; a trailing `/` matches folders
 * only; a `/` at the start or in the middle anchors the pattern to its file's folder;
 * `*`, `?`, `[a-z]`, `**`; `\` escapes. Precedence, lowest first: core.excludesFile
 * (default $XDG_CONFIG_HOME/git/ignore or ~/.config/git/ignore), .git/info/exclude,
 * then each .gitignore from the repository root down; the last matching line wins.
 * ⚠️ Not read: an excludesFile set in a repository's own config, and info/exclude of
 * linked worktrees (where `.git` is a file).
 */
export interface IgnoreHit {
  /** The file and line that ignore it, for the message (the file relative to the repository, or with ~). */
  source: string;
  line: number;
  pattern: string;
}

interface IgnoreRule extends IgnoreHit {
  negate: boolean;
  dirOnly: boolean;
  /** Folder of the file the rule comes from, relative to the repository root ('' at the root). */
  base: string;
  anchored: boolean;
  regex: RegExp;
}

export interface GitIgnore {
  /** The rule that ignores this path, or undefined (not ignored, or not in a repository). */
  ignored(fullPath: string, isDirectory: boolean): IgnoreHit | undefined;
}

const GITIGNORE = '.gitignore';
const COMMENT = '#';
const NEGATION = '!';
const NOT_IN_A_REPOSITORY: GitIgnore = { ignored: () => undefined };

/** fnmatch-style glob (with FNM_PATHNAME) to a regular expression body. */
function globToRegex(glob: string): string {
  let regex = '';
  for (let index = 0; index < glob.length; index++) {
    const character = glob[index];
    if (character === '\\' && index + 1 < glob.length) {
      regex += escapeRegex(glob[++index]);
    } else if (glob.startsWith('**/', index)) {
      regex += '(?:.*/)?';
      index += 2;
    } else if (glob.startsWith('/**', index) && index + 3 === glob.length) {
      regex += '/.*';
      index += 2;
    } else if (glob.startsWith('**', index)) {
      regex += '.*';
      index += 1;
    } else if (character === '*') {
      regex += '[^/]*';
    } else if (character === '?') {
      regex += '[^/]';
    } else if (character === '[') {
      const end = glob.indexOf(']', index + 2);
      if (end === -1) {
        regex += '\\[';
        continue;
      }
      const inside = glob.slice(index + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\');
      regex += `[${inside}]`;
      index = end;
    } else {
      regex += escapeRegex(character);
    }
  }
  return regex;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** The rules of one ignore file. `base` is its folder relative to the repository root. */
export function parseGitignore(text: string, base: string, source: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  text.split(/\r?\n/).forEach((rawLine, index) => {
    let pattern = rawLine.replace(/(?<!\\)\s+$/, '');
    if (!pattern || pattern.startsWith(COMMENT)) return;
    const negate = pattern.startsWith(NEGATION);
    if (negate) pattern = pattern.slice(1);
    if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) pattern = pattern.slice(1);
    const dirOnly = pattern.endsWith('/');
    if (dirOnly) pattern = pattern.slice(0, -1);
    if (!pattern || pattern.endsWith('\\')) return;
    const anchored = pattern.includes('/');
    if (pattern.startsWith('/')) pattern = pattern.slice(1);
    rules.push({ source, line: index + 1, pattern: rawLine.trim(), negate, dirOnly, base, anchored, regex: new RegExp(`^${globToRegex(pattern)}$`) });
  });
  return rules;
}

function ruleMatches(rule: IgnoreRule, relativePath: string, isDirectory: boolean): boolean {
  if (rule.dirOnly && !isDirectory) return false;
  const prefix = rule.base ? `${rule.base}/` : '';
  if (prefix && !relativePath.startsWith(prefix)) return false;
  const inBase = relativePath.slice(prefix.length);
  return rule.anchored ? rule.regex.test(inBase) : rule.regex.test(inBase.slice(inBase.lastIndexOf('/') + 1));
}

/** The last matching rule decides; an ignored parent folder can't be re-included below. */
export function matchIgnore(rules: IgnoreRule[], relativePath: string, isDirectory: boolean): IgnoreHit | undefined {
  const segments = relativePath.split('/');
  for (let depth = 1; depth <= segments.length; depth++) {
    const prefix = segments.slice(0, depth).join('/');
    const prefixIsDirectory = depth < segments.length || isDirectory;
    const last = rules.filter((rule) => ruleMatches(rule, prefix, prefixIsDirectory)).at(-1);
    if (last && !last.negate) return { source: last.source, line: last.line, pattern: last.pattern };
  }
  return undefined;
}

/** `excludesfile = …` in the [core] section of ~/.gitconfig, ~ expanded. */
export function excludesFileFromConfig(config: string, homeDir: string): string | undefined {
  let inCore = false;
  for (const line of config.split(/\r?\n/)) {
    const section = /^\s*\[([^\]\s]+)/.exec(line);
    if (section) {
      inCore = section[1].toLowerCase() === 'core';
      continue;
    }
    const setting = /^\s*excludesfile\s*=\s*"?([^"#;]+?)"?\s*(?:[#;].*)?$/i.exec(line);
    if (inCore && setting) return setting[1].replace(/^~(?=\/|$)/, homeDir);
  }
  return undefined;
}

async function readText(file: string): Promise<string | undefined> {
  return fs.readFile(file, 'utf8').catch(() => undefined);
}

/**
 * Loads the ignore files that apply to these folders: global, .git/info/exclude, and every
 * .gitignore from the repository root down to each folder. Folders outside the repository
 * of `workspace` are never ignored.
 */
export async function loadGitIgnore(workspace: string, folders: string[], homeDir: string, env: NodeJS.ProcessEnv = process.env): Promise<GitIgnore> {
  const repoRoot = await findRepoRoot(workspace);
  if (!repoRoot) return NOT_IN_A_REPOSITORY;
  const toPosix = (fullPath: string) => path.relative(repoRoot, fullPath).split(path.sep).join('/');
  const rules: IgnoreRule[] = [];

  const configured = excludesFileFromConfig((await readText(path.join(homeDir, '.gitconfig'))) ?? '', homeDir);
  const globalFile = configured ?? path.join(env['XDG_CONFIG_HOME'] || path.join(homeDir, '.config'), 'git', 'ignore');
  const globalText = await readText(globalFile);
  if (globalText) rules.push(...parseGitignore(globalText, '', globalFile.replace(homeDir, '~')));
  const excludeText = await readText(path.join(repoRoot, '.git', 'info', 'exclude'));
  if (excludeText) rules.push(...parseGitignore(excludeText, '', '.git/info/exclude'));

  const dirs = new Set<string>(['']);
  for (const folder of folders.filter((candidate) => isPathInside(candidate, repoRoot, true))) {
    const segments = toPosix(folder).split('/').filter(Boolean);
    for (let depth = 1; depth <= segments.length; depth++) dirs.add(segments.slice(0, depth).join('/'));
  }
  const sortedDirs = [...dirs].sort((first, second) => first.split('/').length - second.split('/').length || first.localeCompare(second));
  for (const dir of sortedDirs) {
    const text = await readText(path.join(repoRoot, ...dir.split('/').filter(Boolean), GITIGNORE));
    if (text) rules.push(...parseGitignore(text, dir, dir ? `${dir}/${GITIGNORE}` : GITIGNORE));
  }

  return {
    ignored(fullPath, isDirectory) {
      if (!isPathInside(fullPath, repoRoot)) return undefined;
      return matchIgnore(rules, toPosix(fullPath), isDirectory);
    },
  };
}
