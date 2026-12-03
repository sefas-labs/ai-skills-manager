import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { buildSlashCommands, scanCommandFolders } from '../../src/core/commands';
import { ClaudePlugin, INSTALLED_PLUGINS_FILE, scanClaudePlugins, SettingsFile } from '../../src/core/plugin-commands';
import { tempDir } from '../helpers/fsFixture';

async function writeFile(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

function skillMd(name: string, extra = ''): string {
  return `---\nname: ${name}\ndescription: Does ${name}.\n${extra}---\n\nInstructions.\n`;
}

/** A plugins root with installed_plugins.json (format version 2) listing user-scope installs. */
async function pluginsRoot(root: string, plugins: Record<string, Array<Record<string, string>>>): Promise<string> {
  const pluginsDir = path.join(root, 'plugins');
  await writeFile(path.join(pluginsDir, INSTALLED_PLUGINS_FILE), JSON.stringify({ version: 2, plugins }));
  return pluginsDir;
}

function installAt(pluginsDir: string, marketplace: string, name: string, version: string): Record<string, string> {
  return { scope: 'user', installPath: path.join(pluginsDir, 'cache', marketplace, name, version), version };
}

async function userSettings(root: string, enabledPlugins: Record<string, boolean>): Promise<SettingsFile> {
  const file = path.join(root, 'home', '.claude', 'settings.json');
  await writeFile(file, JSON.stringify({ enabledPlugins }));
  return { file, scope: 'user' };
}

const pluginById = (plugins: ClaudePlugin[], id: string) => plugins.find((plugin) => plugin.id === id);
const namesOf = (plugin: ClaudePlugin | undefined, source: string) => (plugin?.candidates ?? []).filter((entry) => entry.source === source).map((entry) => entry.name).sort();

// ---------- .claude/commands ----------

test('scanCommandFolders: names from paths, frontmatter fields, problems as issues, a missing folder skipped', async () => {
  const root = await tempDir();
  const commands = path.join(root, 'project', '.claude', 'commands');
  await writeFile(path.join(commands, 'deploy.md'), '---\ndescription: Deploy the app\nargument-hint: "[env]"\ndisable-model-invocation: true\n---\nDeploy to $ARGUMENTS.\n');
  await writeFile(path.join(commands, 'frontend', 'component.md'), '# Make a component\n\nCreates it.\n');
  await writeFile(path.join(commands, 'broken.md'), '---\ndescription: "never closed\n---\nBody.\n');
  await writeFile(path.join(commands, 'notes.txt'), 'not a command');
  await writeFile(path.join(commands, '.drafts', 'idea.md'), '# Draft');

  const found = await scanCommandFolders([
    { dir: path.join(root, 'home', '.claude', 'commands'), source: 'personal-command' },
    { dir: commands, source: 'project-command' },
  ]);
  assert.deepEqual(found.map((entry) => entry.name), ['broken', 'deploy', 'frontend:component']);
  const byName = new Map(found.map((entry) => [entry.name, entry]));
  assert.deepEqual(
    { description: byName.get('deploy')?.description, hint: byName.get('deploy')?.argumentHint, modelInvocable: byName.get('deploy')?.modelInvocable, source: byName.get('deploy')?.source },
    { description: 'Deploy the app', hint: '[env]', modelInvocable: false, source: 'project-command' },
  );
  assert.equal(byName.get('frontend:component')?.description, 'Make a component');
  assert.deepEqual(byName.get('broken')?.issues.map((issue) => issue.code), ['command-frontmatter']);
});

// ---------- plugins ----------

test('scanClaudePlugins: enabledPlugins decides per plugin, local over project over user', async () => {
  const root = await tempDir();
  const pluginsDir = path.join(root, 'plugins');
  await pluginsRoot(root, {
    'demo@market': [installAt(pluginsDir, 'market', 'demo', '1.0.0')],
    'off@market': [installAt(pluginsDir, 'market', 'off', '2.0.0')],
    'local-off@market': [installAt(pluginsDir, 'market', 'local-off', '1.0.0')],
    'unmentioned@market': [installAt(pluginsDir, 'market', 'unmentioned', '1.0.0')],
  });
  for (const name of ['demo', 'off', 'local-off', 'unmentioned']) {
    await writeFile(path.join(pluginsDir, 'cache', 'market', name, name === 'off' ? '2.0.0' : '1.0.0', 'skills', 'hello', 'SKILL.md'), skillMd('hello'));
  }
  const user = await userSettings(root, { 'demo@market': true, 'off@market': true, 'local-off@market': true, 'ghost@market': true });
  const project: SettingsFile = { file: path.join(root, 'project', '.claude', 'settings.json'), scope: 'project' };
  const local: SettingsFile = { file: path.join(root, 'project', '.claude', 'settings.local.json'), scope: 'local' };
  await writeFile(project.file, JSON.stringify({ enabledPlugins: { 'off@market': false } }));
  await writeFile(local.file, JSON.stringify({ enabledPlugins: { 'local-off@market': false } }));

  const scan = await scanClaudePlugins({ pluginsRoot: pluginsDir, settingsFiles: [local, project, user], workspaceFolder: path.join(root, 'project') });
  assert.deepEqual(scan.issues, []);
  const summary = scan.plugins.map((plugin) => [plugin.id, plugin.enabled, plugin.decidedBy, plugin.candidates.length]);
  assert.deepEqual(summary, [
    ['demo@market', true, user.file, 1],
    ['ghost@market', true, user.file, 0],
    ['local-off@market', false, local.file, 0],
    ['off@market', false, project.file, 0],
    ['unmentioned@market', false, undefined, 0],
  ]);
  assert.deepEqual(pluginById(scan.plugins, 'ghost@market')?.issues.map((issue) => issue.code), ['plugin-not-installed']);
  assert.equal(pluginById(scan.plugins, 'demo@market')?.version, '1.0.0');
});

test('scanClaudePlugins: manifest skills add to skills/, manifest commands replace commands/, paths stay inside the plugin', async () => {
  const root = await tempDir();
  const pluginsDir = path.join(root, 'plugins');
  const install = installAt(pluginsDir, 'market', 'demo', '1.0.0');
  await pluginsRoot(root, { 'demo@market': [install] });
  const dir = install['installPath'];
  await writeFile(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'demo', skills: './extra/', commands: ['./cmds', './single.md', '../outside'] }));
  await writeFile(path.join(dir, 'skills', 'review', 'SKILL.md'), skillMd('review-code'));
  await writeFile(path.join(dir, 'extra', 'lint', 'SKILL.md'), skillMd('lint', 'user-invocable: false\n'));
  await writeFile(path.join(dir, 'skills', 'notes.md'), 'not a skill folder');
  await writeFile(path.join(dir, 'commands', 'ignored.md'), 'Replaced by the manifest.');
  await writeFile(path.join(dir, 'cmds', 'plan.md'), '---\ndescription: Plan the work\nargument-hint: <goal>\n---\nPlan it.\n');
  await writeFile(path.join(dir, 'cmds', 'notes.toml'), 'description = "another tool"');
  await writeFile(path.join(dir, 'single.md'), 'Do one thing.\n');
  const user = await userSettings(root, { 'demo@market': true });

  const scan = await scanClaudePlugins({ pluginsRoot: pluginsDir, settingsFiles: [user] });
  const demo = pluginById(scan.plugins, 'demo@market');
  assert.deepEqual(namesOf(demo, 'plugin-skill'), ['lint', 'review-code']);
  assert.deepEqual(namesOf(demo, 'plugin-command'), ['plan', 'single']);
  assert.deepEqual(demo?.issues.map((issue) => issue.code), ['plugin-manifest'], 'the ../outside path is reported');
  assert.equal(demo?.candidates.find((entry) => entry.name === 'review-code')?.dirName, 'review');

  const { commands, claudeOnly } = buildSlashCommands(demo?.candidates ?? []);
  assert.deepEqual(commands.map((entry) => [entry.command, entry.argumentHint]), [
    ['/demo:plan', '<goal>'],
    ['/demo:review-code', undefined],
    ['/demo:single', undefined],
  ]);
  assert.deepEqual(claudeOnly.map((entry) => entry.command), ['/demo:lint']);
});

test('scanClaudePlugins: the object form of commands, a SKILL.md at the plugin root, and a plugin without a manifest', async () => {
  const root = await tempDir();
  const pluginsDir = path.join(root, 'plugins');
  const tools = installAt(pluginsDir, 'market', 'tools', '3.1.0');
  const bare = installAt(pluginsDir, 'market', 'bare', '0.1.0');
  await pluginsRoot(root, { 'tools@market': [tools], 'bare@market': [bare] });
  await writeFile(
    path.join(tools['installPath'], '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'tools',
      commands: {
        status: { source: './docs/status.md', argumentHint: '[env]' },
        about: { content: 'Explain what this plugin provides.', description: 'Describe this plugin' },
        broken: { source: './docs/status.md', content: 'both set' },
      },
    }),
  );
  await writeFile(path.join(tools['installPath'], 'docs', 'status.md'), '---\ndescription: Show the deployment status\nargument-hint: ignored\n---\nStatus.\n');
  await writeFile(path.join(tools['installPath'], 'SKILL.md'), skillMd('single'));
  await writeFile(path.join(bare['installPath'], 'commands', 'hello.md'), 'Say hello.\n');
  const user = await userSettings(root, { 'tools@market': true, 'bare@market': true });

  const scan = await scanClaudePlugins({ pluginsRoot: pluginsDir, settingsFiles: [user] });
  const toolsPlugin = pluginById(scan.plugins, 'tools@market');
  const byName = new Map((toolsPlugin?.candidates ?? []).map((entry) => [entry.name, entry]));
  assert.deepEqual([...byName.keys()].sort(), ['about', 'single', 'status']);
  assert.deepEqual(
    { description: byName.get('status')?.description, hint: byName.get('status')?.argumentHint, hasFile: Boolean(byName.get('status')?.file) },
    { description: 'Show the deployment status', hint: '[env]', hasFile: true },
  );
  assert.deepEqual({ description: byName.get('about')?.description, file: byName.get('about')?.file }, { description: 'Describe this plugin', file: undefined });
  assert.equal(byName.get('single')?.source, 'plugin-skill');
  assert.deepEqual(toolsPlugin?.issues.map((issue) => issue.code), ['plugin-manifest'], '"broken" sets both source and content');

  const barePlugin = pluginById(scan.plugins, 'bare@market');
  assert.equal(barePlugin?.name, 'bare');
  assert.deepEqual(barePlugin?.candidates.map((entry) => [entry.source, entry.name, entry.plugin, entry.description]), [['plugin-command', 'hello', 'bare', 'Say hello.']]);
});

test('scanClaudePlugins: uses the install for this workspace, reports unreadable settings, and is empty without installed_plugins.json', async () => {
  const root = await tempDir();
  const pluginsDir = path.join(root, 'plugins');
  const workspace = path.join(root, 'project');
  const forOther = path.join(pluginsDir, 'cache', 'market', 'proj', 'other');
  const forThis = path.join(pluginsDir, 'cache', 'market', 'proj', 'this');
  await pluginsRoot(root, {
    'proj@market': [
      { scope: 'project', projectPath: path.join(root, 'elsewhere'), installPath: forOther, version: '1.0.0' },
      { scope: 'project', projectPath: workspace, installPath: forThis, version: '1.1.0' },
      { scope: 'user', installPath: forOther, version: '1.0.0' },
    ],
  });
  await writeFile(path.join(forThis, 'skills', 'mine', 'SKILL.md'), skillMd('mine'));
  const project: SettingsFile = { file: path.join(workspace, '.claude', 'settings.json'), scope: 'project' };
  await writeFile(project.file, JSON.stringify({ enabledPlugins: { 'proj@market': true } }));
  const user: SettingsFile = { file: path.join(root, 'home', '.claude', 'settings.json'), scope: 'user' };
  await writeFile(user.file, '{\n  // a comment makes this JSONC\n  "enabledPlugins": {}\n}\n');

  const scan = await scanClaudePlugins({ pluginsRoot: pluginsDir, settingsFiles: [project, user], workspaceFolder: workspace });
  const plugin = pluginById(scan.plugins, 'proj@market');
  assert.equal(plugin?.installPath, forThis);
  assert.equal(plugin?.version, '1.1.0');
  assert.deepEqual(namesOf(plugin, 'plugin-skill'), ['mine']);
  assert.deepEqual(scan.issues.map((issue) => issue.code), ['plugins-json']);
  assert.match(scan.issues[0].message, /isn't plain JSON/);

  const empty = await scanClaudePlugins({ pluginsRoot: path.join(root, 'no-plugins-here'), settingsFiles: [] });
  assert.deepEqual(empty, { plugins: [], issues: [] });
});
