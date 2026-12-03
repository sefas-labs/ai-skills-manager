import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { buildAgentCommands, codexCustomPrompts, copilotPromptFiles, cursorCommandFiles } from '../../src/core/agent-commands';
import type { ResolvedLocation, SkillRecord } from '../../src/core/types';
import { tempDir } from '../helpers/fsFixture';

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

test('cursorCommandFiles: top-level .md files become /name, marked as the older format', async () => {
  const root = await tempDir();
  const dir = path.join(root, '.cursor', 'commands');
  await write(path.join(dir, 'deploy.md'), '---\ndescription: Deploy it\n---\nDeploy.\n');
  await write(path.join(dir, 'notes.txt'), 'not a command');
  await write(path.join(dir, 'sub', 'nested.md'), 'Not read: only the top level.\n');
  const commands = await cursorCommandFiles([{ dir, scope: 'project' }, { dir: path.join(root, 'missing'), scope: 'user' }]);
  assert.deepEqual(
    commands.map((entry) => [entry.command, entry.source, entry.scope, entry.description]),
    [['/deploy', 'command-file', 'project', 'Deploy it']],
  );
  assert.match(commands[0].deprecated ?? '', /migrate-to-skills/);
});

test('copilotPromptFiles: the name field wins over the file name; other .md files are ignored', async () => {
  const root = await tempDir();
  const dir = path.join(root, '.github', 'prompts');
  await write(path.join(dir, 'review-code.prompt.md'), '---\nname: review\ndescription: Review the change\nargument-hint: "[file]"\n---\nReview.\n');
  await write(path.join(dir, 'tests.prompt.md'), '# Write tests\n\nFor the current file.\n');
  await write(path.join(dir, 'README.md'), 'Not a prompt file.\n');
  const commands = await copilotPromptFiles([{ dir, scope: 'project' }]);
  assert.deepEqual(
    commands.map((entry) => [entry.command, entry.argumentHint, entry.description]),
    [
      ['/review', '[file]', 'Review the change'],
      ['/tests', undefined, 'Write tests'],
    ],
  );
  assert.match(commands[0].deprecated ?? '', /Local/);
});

test('codexCustomPrompts: top-level .md files run as /prompts:name and are deprecated', async () => {
  const root = await tempDir();
  const dir = path.join(root, '.codex', 'prompts');
  await write(path.join(dir, 'draftpr.md'), '---\ndescription: Draft a PR\nargument-hint: FILES=<paths>\n---\nDraft.\n');
  await write(path.join(dir, 'archive', 'old.md'), 'Not read.\n');
  const commands = await codexCustomPrompts([{ dir, scope: 'user' }]);
  assert.deepEqual(
    commands.map((entry) => [entry.command, entry.argumentHint]),
    [['/prompts:draftpr', 'FILES=<paths>']],
  );
  assert.match(commands[0].deprecated ?? '', /deprecated/);
});

test('buildAgentCommands: skills first, then files; a prompt file with a skill’s name is reported as a clash', async () => {
  const root = await tempDir();
  const promptsDir = path.join(root, '.github', 'prompts');
  await write(path.join(promptsDir, 'lint.prompt.md'), 'Lint.\n');
  const location: ResolvedLocation = { id: 'agents', path: '/x', label: '.agents/skills', scope: 'workspace', readers: ['copilot'], readOnly: false, exists: true, skillCount: 1, ignoredEntries: [] };
  const skill: SkillRecord = {
    id: 'agents/lint', name: 'lint', dirName: 'lint', description: 'Runs the linter.', dir: '/x/lint', realDir: '/x/lint', isSymlink: false, skillFile: '/x/lint/SKILL.md',
    locationId: 'agents', scope: 'workspace', visibleTo: ['copilot'], frontmatter: { name: 'lint' }, issues: [], readOnly: false, skillMdBytes: 10, skillMdLines: 2,
  };
  const list = await buildAgentCommands('copilot', [skill], [location], { cursorCommands: [], codexPrompts: [], copilotPrompts: [{ dir: promptsDir, scope: 'project' }] }, (entry) => entry.file ?? entry.name);
  assert.deepEqual(
    list.commands.map((entry) => [entry.command, entry.source, entry.sameNameAs]),
    [
      ['/lint', 'skill', [path.join(promptsDir, 'lint.prompt.md')]],
      ['/lint', 'prompt-file', ['/x/lint/SKILL.md']],
    ],
  );
});
