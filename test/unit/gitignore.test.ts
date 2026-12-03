import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excludesFileFromConfig, matchIgnore, parseGitignore } from '../../src/core/gitignore';

const ignored = (text: string, relativePath: string, isDirectory = true, base = '') => matchIgnore(parseGitignore(text, base, '.gitignore'), relativePath, isDirectory)?.pattern;

test('gitignore: folders, anchors, globs and the folder-only slash', () => {
  assert.equal(ignored('.agents/', '.agents/skills/x'), '.agents/', 'an ignored folder ignores everything inside');
  assert.equal(ignored('.agents/', '.agents', false), undefined, 'a trailing slash matches folders only');
  assert.equal(ignored('skills', 'a/b/skills'), 'skills', 'no slash: any level');
  assert.equal(ignored('/skills', 'a/skills'), undefined, 'a leading slash anchors to the file’s folder');
  assert.equal(ignored('a/skills', 'x/a/skills'), undefined, 'a middle slash anchors too');
  assert.equal(ignored('**/skills', 'x/y/skills'), '**/skills');
  assert.equal(ignored('.agents/**', '.agents/skills/x'), '.agents/**');
  assert.equal(ignored('a/**/b', 'a/x/y/b'), 'a/**/b');
  assert.equal(ignored('*.md', 'docs/x.md', false), '*.md');
  assert.equal(ignored('sk?lls', 'skills'), 'sk?lls');
  assert.equal(ignored('[a-c]gents', 'bgents'), '[a-c]gents');
  assert.equal(ignored('# .agents/\n\n', '.agents'), undefined, 'comments and blank lines');
  assert.equal(ignored('\\#tag', '#tag'), '\\#tag', 'escaped #');
  assert.equal(ignored('skills', 'other/skills', true, 'sub'), undefined, 'a nested .gitignore applies below its folder only');
  assert.equal(ignored('skills', 'sub/x/skills', true, 'sub'), 'skills');
});

test('gitignore: the last matching line wins, but nothing is re-included below an ignored folder', () => {
  assert.equal(ignored('.agents/*\n!.agents/skills/', '.agents/skills/x'), undefined, 're-included folder');
  assert.equal(ignored('.agents/\n!.agents/skills/', '.agents/skills/x'), '.agents/', 'the parent stays excluded');
  assert.equal(ignored('!.agents/\n.agents/', '.agents/skills'), '.agents/');
});

test('excludesFileFromConfig: [core] excludesfile, with ~ expanded', () => {
  assert.equal(excludesFileFromConfig('[user]\n  name = x\n[core]\n  excludesfile = ~/.gitignore_global\n', '/h'), '/h/.gitignore_global');
  assert.equal(excludesFileFromConfig('[core]\n\texcludesFile = "/etc/ignore" # comment\n', '/h'), '/etc/ignore');
  assert.equal(excludesFileFromConfig('[other]\nexcludesfile = /nope\n', '/h'), undefined);
});
