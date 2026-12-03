// Loads the real bundled extension (dist/extension.js) against a fake `vscode`
// module and exercises activation, the tree view and the dashboard handshake.
// Run after `npm run build`:  node --test "test/smoke/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
import { makeFakeVscode, root, setupFs } from './harness.mjs';

test('extension activates, lists skills and answers the dashboard handshake', async () => {
  const { tmp, home, workspace } = setupFs();
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const state = { workspace, commands: new Map(), executed: [], opened: [], messages: [] };
  const fake = makeFakeVscode(state);
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return fake;
    return origLoad.call(this, request, ...rest);
  };
  try {
    const ext = require(path.join(root, 'dist/extension.js'));
    const memento = new Map();
    const globalState = { get: (k) => memento.get(k), update: async (k, v) => { memento.set(k, v); } };
    const context = { subscriptions: [], extensionUri: fake.Uri.file(root), globalStorageUri: fake.Uri.file(path.join(tmp, 'storage')), globalState };
    await ext.activate(context);

    // Every command declared in package.json is registered.
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const declared = pkg.contributes.commands.map((c) => c.command).sort();
    assert.deepEqual([...state.commands.keys()].sort(), declared);

    await state.commands.get('skillsManager.refresh')();
    const scopes = await state.tree.getChildren();
    assert.deepEqual(scopes.map((s) => s.scope), ['workspace', 'global']);
    const globalLocs = await state.tree.getChildren(scopes[1]);
    assert.ok(globalLocs.length >= 2);
    const skills = await state.tree.getChildren(globalLocs[0]);
    const item = state.tree.getTreeItem(skills[0]);
    assert.equal(item.label, 'global-one');
    assert.match(item.description, /warning/); // duplicate across .claude and .agents for Cursor/Copilot
    assert.ok(state.view.badge && state.view.badge.value >= 1);

    // Tree commands
    await state.commands.get('skillsManager.copySkillPath')(skills[0]);
    assert.match(state.clipboard, /global-one$/);
    await state.commands.get('skillsManager.openSkillFile')(skills[0]);
    assert.match(state.opened.at(-1), /SKILL\.md$/);

    // Dashboard: CSP + nonce, then ready → state message
    await state.commands.get('skillsManager.openDashboard')();
    assert.match(state.panel.webview.html, /Content-Security-Policy/);
    assert.match(state.panel.webview.html, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
    assert.doesNotMatch(state.panel.webview.html, /unsafe-inline|unsafe-eval/);
    await state.send({ type: 'ready' });
    const st = state.panelMessages.find((m) => m.type === 'state');
    assert.ok(st, 'state posted to webview');
    assert.equal(st.state.skills.length, 3);
    assert.deepEqual(st.state.providers.map((p) => p.id), ['claude-code', 'cursor', 'codex', 'copilot']);
    assert.ok(!JSON.stringify(st.state).includes('accessToken'));
    assert.deepEqual(st.state.host, { appName: 'Cursor', agentId: 'cursor' });
    assert.ok(st.state.agents['cursor'].evidence.includes('built into this editor'));
    assert.ok(st.state.agents['claude-code'].evidence.includes('extension anthropic.claude-code'));

    const proj = st.state.skills.find((s) => s.name === 'project-skill');
    await state.send({ type: 'getDetail', skillId: proj.id });
    const detail = state.panelMessages.find((m) => m.type === 'detail');
    assert.deepEqual(detail.detail.files, ['SKILL.md', 'scripts/run.sh']);
    assert.match(detail.detail.body, /Body of project-skill/);

    // Bad URL is reported back as an error, not thrown.
    await state.send({ type: 'inspect', url: 'https://gitlab.com/x/y' });
    const err = state.panelMessages.find((m) => m.type === 'error');
    assert.match(err.message, /github\.com/);

    // Team tab: reads the bundled templates from the extension folder.
    const lastTeam = () => state.panelMessages.filter((m) => m.type === 'team').at(-1).team;
    await state.send({ type: 'getTeam' });
    const team = lastTeam();
    assert.deepEqual(team.files.map((f) => [f.scope, f.exists]), [['workspace', false], ['global', false]]);
    assert.equal(team.effective, 'default');
    assert.equal(team.defaultConfig.roles.length, 6);
    assert.deepEqual(team.bundledAgents.map((a) => a.name), ['architect', 'code-reviewer', 'principal-dev', 'qa-engineer', 'security-reviewer', 'ux-designer']);
    assert.deepEqual(team.skill.map((s) => s.exists), [false, false]);
    assert.equal(team.agentTeams.state, 'unset');
    // Only skills Claude Code loads are suggested (.agents/skills is not one of its folders).
    assert.ok(team.skillSuggestions.includes('global-one'));
    assert.ok(!team.skillSuggestions.includes('project-skill'));

    // Cancelling the confirmation writes nothing.
    const teamFile = path.join(workspace, '.claude/team.json');
    await state.send({ type: 'saveTeam', scope: 'workspace', config: team.defaultConfig });
    assert.ok(!fs.existsSync(teamFile));
    assert.ok(!state.panelMessages.some((m) => m.type === 'teamSaved'));

    // Confirming writes team.json, the /team skill and the agents.
    const answerModal = fake.window.showInformationMessage;
    fake.window.showInformationMessage = async (...args) => (args[1] && args[1].modal ? args[2] : undefined);
    try {
      await state.send({ type: 'saveTeam', scope: 'workspace', config: team.defaultConfig });
      assert.ok(state.panelMessages.some((m) => m.type === 'teamSaved' && m.scope === 'workspace'));
      assert.equal(JSON.parse(fs.readFileSync(teamFile, 'utf8')).roles.length, 6);
      assert.equal(lastTeam().effective, 'workspace');

      await state.send({ type: 'installTeamSkill', scope: 'global' });
      assert.ok(fs.existsSync(path.join(home, '.claude/skills/team/SKILL.md')));
      assert.deepEqual(lastTeam().skill.map((s) => [s.scope, s.exists, s.matchesBundled]), [['workspace', false, false], ['global', true, true]]);

      await state.send({ type: 'installTeamAgents', scope: 'workspace', names: ['architect', 'qa-engineer'] });
      assert.deepEqual(fs.readdirSync(path.join(workspace, '.claude/agents')).sort(), ['architect.md', 'qa-engineer.md']);
      assert.deepEqual(lastTeam().agents.map((a) => [a.name, a.scope]), [['architect', 'workspace'], ['qa-engineer', 'workspace']]);
    } finally {
      fake.window.showInformationMessage = answerModal;
    }
    assert.ok(!state.panelMessages.some((m) => m.type === 'error' && m.op !== 'inspect'), 'no team operation failed');

    // Commands tab: a project command file and an enabled Claude Code plugin.
    const write = (file, content) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    };
    write(path.join(workspace, '.claude/commands/frontend/component.md'), '---\ndescription: Make a component\n---\nCreate it.\n');
    const pluginDir = path.join(home, '.claude/plugins/cache/local/demo/1.0.0');
    write(path.join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'demo@local': [{ scope: 'user', installPath: pluginDir, version: '1.0.0' }] } }));
    write(path.join(pluginDir, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'demo' }));
    write(path.join(pluginDir, 'skills/review/SKILL.md'), '---\nname: review\ndescription: Review the change.\n---\nReview.\n');
    write(path.join(pluginDir, 'commands/hello.md'), '---\ndescription: Say hello\n---\nHello.\n');
    write(path.join(home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'demo@local': true } }));
    // Other agents: a Copilot prompt file and a Codex custom prompt.
    write(path.join(workspace, '.github/prompts/review.prompt.md'), '---\ndescription: Review the change\n---\nReview.\n');
    write(path.join(home, '.codex/prompts/draftpr.md'), '---\ndescription: Draft a PR\n---\nDraft.\n');

    // After a rescan, the /team skill installed above is a personal command.
    await state.commands.get('skillsManager.refresh')();
    await state.send({ type: 'getCommands' });
    const commands = state.panelMessages.filter((m) => m.type === 'commands').at(-1).commands;
    assert.deepEqual(
      commands.commands.map((c) => [c.command, c.source]),
      [
        ['/global-one', 'personal-skill'],
        ['/team', 'personal-skill'],
        ['/frontend:component', 'project-command'],
        ['/demo:hello', 'plugin-command'],
        ['/demo:review', 'plugin-skill'],
      ],
    );
    assert.equal(commands.commands.find((c) => c.command === '/team').modelInvocable, false, '/team only runs when you type it');
    assert.deepEqual(commands.plugins.map((p) => [p.id, p.enabled, p.commandCount, p.decidedBy]), [['demo@local', true, 2, '~/.claude/settings.json']]);
    assert.deepEqual(commands.notInClaude.map((s) => s.name), ['project-skill']);
    assert.deepEqual(commands.issues, []);

    const hello = commands.commands.find((c) => c.command === '/demo:hello');
    await state.send({ type: 'openCommandFile', file: hello.file });
    assert.equal(state.opened.at(-1), hello.file);
    const errorsBefore = state.panelMessages.filter((m) => m.type === 'error').length;
    await state.send({ type: 'openCommandFile', file: path.join(home, '.claude/settings.json') });
    const newErrors = state.panelMessages.filter((m) => m.type === 'error').slice(errorsBefore);
    assert.deepEqual(newErrors.map((m) => m.op), ['openCommandFile'], 'only files from the list can be opened');
    assert.notEqual(state.opened.at(-1), path.join(home, '.claude/settings.json'));

    await state.send({ type: 'copyCommand', command: '/demo:hello' });
    assert.equal(state.clipboard, '/demo:hello');
    await state.send({ type: 'copyCommand', command: 'not a command' });
    assert.equal(state.clipboard, '/demo:hello');

    // Cursor, Codex and Copilot: their skills and command or prompt files.
    const byAgent = Object.fromEntries(commands.agents.map((agent) => [agent.agent, agent.commands.map((entry) => entry.command)]));
    assert.deepEqual(Object.keys(byAgent), ['cursor', 'codex', 'copilot']);
    assert.ok(byAgent.codex.includes('$project-skill'), byAgent.codex.join(' '));
    assert.ok(byAgent.codex.includes('/prompts:draftpr'), byAgent.codex.join(' '));
    assert.ok(byAgent.copilot.includes('/project-skill') && byAgent.copilot.includes('/review'), byAgent.copilot.join(' '));
    assert.ok(byAgent.cursor.includes('/project-skill'), byAgent.cursor.join(' '));
    // global-one sits in ~/.claude/skills and ~/.agents/skills: Cursor sees both, so they are reported as the same name.
    const cursorGlobal = commands.agents.find((agent) => agent.agent === 'cursor').commands.filter((entry) => entry.command === '/global-one');
    assert.ok(cursorGlobal.length === 2 && cursorGlobal.every((entry) => entry.sameNameAs.length === 1), JSON.stringify(cursorGlobal));
    const draft = commands.agents.find((agent) => agent.agent === 'codex').commands.find((entry) => entry.command === '/prompts:draftpr');
    await state.send({ type: 'openCommandFile', file: draft.file });
    assert.equal(state.opened.at(-1), draft.file);
    await state.send({ type: 'copyCommand', command: '$project-skill' });
    assert.equal(state.clipboard, '$project-skill');

    // Remove duplicates: the two global-one copies differ, so nothing is proposed or touched.
    await state.send({ type: 'removeDuplicates' });
    assert.ok(state.messages.includes('No duplicate can be removed safely.'), state.messages.join(' | '));
    assert.ok(fs.existsSync(path.join(home, '.agents/skills/global-one/SKILL.md')));
  } finally {
    Module._load = origLoad;
  }
});

test('Add to project: dashboard message → picker → confirmation → files copied into the workspace', async () => {
  const { tmp, home, workspace } = setupFs();
  process.env.HOME = home;
  const state = { workspace, commands: new Map(), executed: [], opened: [], messages: [] };
  const fake = makeFakeVscode(state);
  const asked = [];
  fake.window.showQuickPick = async (items, o) => { asked.push(o.title); return items[0]; };
  fake.window.showInformationMessage = async (msg, opts, ...actions) => { state.messages.push(msg); return opts?.modal ? actions[0] : undefined; };
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return fake;
    return origLoad.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve(path.join(root, 'dist/extension.js'))];
    const ext = require(path.join(root, 'dist/extension.js'));
    const memento = new Map();
    await ext.activate({ subscriptions: [], extensionUri: fake.Uri.file(root), globalStorageUri: fake.Uri.file(path.join(tmp, 'storage')), globalState: { get: (k) => memento.get(k), update: async (k, v) => memento.set(k, v) } });
    await state.commands.get('skillsManager.refresh')();
    await state.commands.get('skillsManager.openDashboard')();
    await state.send({ type: 'ready' });
    const global = state.panelMessages.find((m) => m.type === 'state').state.skills.find((s) => s.scope === 'global');
    await state.send({ type: 'addToProject', skillId: global.id });
    assert.match(asked[0], /to the project/);
    assert.ok(state.messages.some((m) => /^Add ".*" to the project/.test(m)), 'confirmation shown');
    assert.ok(state.messages.some((m) => /^Added /.test(m)), 'success toast shown');
    const copied = fs.readdirSync(workspace, { recursive: true }).filter((f) => f.endsWith(`${global.dirName}${path.sep}SKILL.md`));
    assert.equal(copied.length, 1, `copied into the project: ${copied}`);
  } finally {
    Module._load = origLoad;
  }
});

test('Use this copy: the other copy is replaced with the chosen version and stops being a conflict', async () => {
  const { tmp, home, workspace } = setupFs();
  process.env.HOME = home;
  const state = { workspace, commands: new Map(), executed: [], opened: [], messages: [] };
  const fake = makeFakeVscode(state);
  fake.window.showQuickPick = async (items) => items.find((i) => i.action === 'sync');
  fake.window.showWarningMessage = async (msg, opts, ...actions) => { state.messages.push(msg); return opts?.modal ? actions[0] : undefined; };
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return fake;
    return origLoad.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve(path.join(root, 'dist/extension.js'))];
    const ext = require(path.join(root, 'dist/extension.js'));
    const memento = new Map();
    await ext.activate({ subscriptions: [], extensionUri: fake.Uri.file(root), globalStorageUri: fake.Uri.file(path.join(tmp, 'storage')), globalState: { get: (k) => memento.get(k), update: async (k, v) => memento.set(k, v) } });
    await state.commands.get('skillsManager.refresh')();
    await state.commands.get('skillsManager.openDashboard')();
    await state.send({ type: 'ready' });
    const st = state.panelMessages.findLast((m) => m.type === 'state').state;
    const chosen = st.skills.find((s) => s.name === 'global-one' && s.displayDir.includes('.claude'));
    assert.ok(chosen.issues.some((i) => i.code.startsWith('duplicate:')));
    await state.send({ type: 'chooseCopy', skillId: chosen.id });
    assert.ok(state.messages.some((m) => /^Use this copy/.test(m)), 'confirmation shown');
    assert.match(fs.readFileSync(path.join(home, '.agents/skills/global-one/SKILL.md'), 'utf8'), /A test skill/);
    const after = state.panelMessages.findLast((m) => m.type === 'state').state.skills.filter((s) => s.name === 'global-one');
    assert.ok(after.every((s) => !s.issues.some((i) => i.code.startsWith('duplicate:'))), 'no longer a duplicate warning');
  } finally {
    Module._load = origLoad;
  }
});
