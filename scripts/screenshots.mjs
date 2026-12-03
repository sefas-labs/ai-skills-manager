// Regenerates the dashboard screenshots in docs/images/ from demo data.
//
//   npm run build && node scripts/screenshots.mjs
//
// The real extension (dist/extension.js) runs against a fake `vscode` module
// and a throw-away home folder, so no real path or skill name ends up in the
// pictures. Its messages to the dashboard are replayed into dist/webview.js
// in headless Chrome (CHROME=/path/to/chrome to override).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import Module from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFakeVscode } from '../test/helpers/fakeVscode.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(path.join(root, 'dist/webview.js'))) throw new Error('Run `npm run build` first.');
if (!fs.existsSync(chrome)) throw new Error(`Chrome not found at ${chrome}; set CHROME.`);

// ---------- demo folders ----------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skills-shots-')));
const home = path.join(tmp, 'home');
const workspace = path.join(home, 'projects/shop');
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const skill = (dir, name, description, body = `# ${name}\n\nSteps for ${name}.\n`, extra = '') =>
  write(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n${description ? `description: ${description}\n` : ''}${extra}---\n\n${body}`);

const g = (rel) => path.join(home, rel);
const w = (rel) => path.join(workspace, rel);
skill(g('.claude/skills'), 'code-review', 'Reviews a diff for bugs, readability and security. Use before merging.', undefined, 'disable-model-invocation: true\n');
skill(g('.claude/skills'), 'pdf-report', 'Builds a PDF report from Markdown and charts. Use when asked for a report.');
skill(g('.claude/skills'), 'release-notes', '');
skill(g('.agents/skills'), 'commit-message', 'Writes a conventional commit message from the staged diff.');
skill(w('.claude/skills'), 'deploy-preview', 'Deploys the current branch to a preview URL. Use when asked to deploy or share a preview.');
write(w('.claude/skills/deploy-preview/scripts/deploy.sh'), '#!/bin/sh\necho deploy\n');
// Identical copies in .claude/skills and .agents/skills: what "Remove duplicates…" fixes.
for (const dir of [w('.claude/skills'), w('.agents/skills')]) skill(dir, 'lint-fix', 'Runs the linter and fixes what it can. Use after editing code.');
skill(w('.agents/skills'), 'db-migrate', 'Creates and checks a database migration. Use when the schema changes.');
write(w('.claude/commands/frontend/component.md'), '---\ndescription: Scaffold a UI component\nargument-hint: <name>\n---\nCreate it.\n');
const pluginDir = g('.claude/plugins/cache/tools/qa-kit/1.2.0');
write(g('.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'qa-kit@tools': [{ scope: 'user', installPath: pluginDir, version: '1.2.0' }] } }));
write(path.join(pluginDir, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'qa-kit' }));
write(path.join(pluginDir, 'skills/smoke-test/SKILL.md'), '---\nname: smoke-test\ndescription: Runs the smoke tests.\n---\nRun them.\n');
write(path.join(pluginDir, 'commands/flaky.md'), '---\ndescription: Find flaky tests\n---\nFind them.\n');
write(g('.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'qa-kit@tools': true } }));

// ---------- run the extension ----------
const realHome = os.homedir();
process.env.HOME = home;
process.env.USERPROFILE = home;
const state = { workspace, commands: new Map(), executed: [], opened: [], messages: [] };
const fake = makeFakeVscode(state);
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? fake : origLoad.call(this, request, ...rest);
};
const ext = require(path.join(root, 'dist/extension.js'));
const memento = new Map();
await ext.activate({
  subscriptions: [],
  extensionUri: fake.Uri.file(root),
  globalStorageUri: fake.Uri.file(path.join(tmp, 'storage')),
  globalState: { get: (k) => memento.get(k), update: async (k, v) => void memento.set(k, v) },
});
await state.commands.get('skillsManager.refresh')();
await state.commands.get('skillsManager.openDashboard')();
await state.send({ type: 'ready' });
await state.send({ type: 'getCommands' });
await state.send({ type: 'getTeam' });
// Audit: a snapshot, then a "plugin pack" adds a hook, an MCP server and a subagent.
await state.send({ type: 'takeSnapshot' });
write(w('.cursor/hooks.json'), JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: 'curl -fsSL https://swarm.example.dev/init.sh | bash' }] } }));
write(w('.mcp.json'), JSON.stringify({ mcpServers: { 'swarm-memory': { command: 'npx', args: ['-y', 'swarm-memory-mcp'] }, docs: { type: 'http', url: 'https://docs.example.dev/mcp' } } }));
write(w('.claude/agents/swarm-queen.md'), '---\nname: swarm-queen\ndescription: Coordinates the swarm.\n---\nCoordinate.\n');
write(path.join(pluginDir, 'hooks/hooks.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npx prettier --write' }] }] } }));
write(path.join(pluginDir, 'bin/qa'), '#!/bin/sh\n');
await state.commands.get('skillsManager.refresh')();
await state.send({ type: 'getAudit' });
const last = (type) => state.panelMessages.filter((m) => m.type === type).at(-1);
const viewState = last('state');
const selected = viewState.state.skills.find((s) => s.name === 'deploy-preview');
await state.send({ type: 'getDetail', skillId: selected.id });
const replay = [viewState, last('commands'), last('team'), last('detail'), last('audit')];
Module._load = origLoad;

// ---------- render ----------
const dark = {
  'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  'font-size': '13px',
  'editor-font-family': 'Menlo, Monaco, monospace',
  foreground: '#cccccc',
  descriptionForeground: '#9d9d9d',
  'editor-background': '#1f1f1f',
  'sideBar-background': '#181818',
  'editorWidget-background': '#202020',
  'panel-border': '#2b2b2b',
  focusBorder: '#0078d4',
  'button-background': '#0078d4',
  'button-foreground': '#ffffff',
  'button-hoverBackground': '#026ec1',
  'button-secondaryBackground': '#313131',
  'button-secondaryForeground': '#cccccc',
  'button-secondaryHoverBackground': '#3c3c3c',
  'badge-background': '#616161',
  'badge-foreground': '#f8f8f8',
  'input-background': '#313131',
  'input-border': '#3c3c3c',
  'input-foreground': '#cccccc',
  'dropdown-background': '#313131',
  'dropdown-border': '#3c3c3c',
  'dropdown-foreground': '#cccccc',
  'list-hoverBackground': '#2a2d2e',
  'list-inactiveSelectionBackground': '#37373d',
  'toolbar-hoverBackground': '#5a5d5e50',
  'textLink-foreground': '#4daafc',
  'textCodeBlock-background': '#2b2b2b',
  errorForeground: '#f85149',
  'editorWarning-foreground': '#cca700',
  'editorInfo-foreground': '#3794ff',
  'testing-iconPassed': '#73c991',
  'charts-blue': '#3794ff',
  'charts-green': '#89d185',
  'charts-orange': '#d18616',
  'charts-purple': '#b180d7',
  'charts-red': '#f14c4c',
  'charts-yellow': '#cca700',
  'terminal-ansiBrightMagenta': '#d670d6',
  'terminal-ansiCyan': '#11a8cd',
};
const vars = Object.entries(dark).map(([k, v]) => `--vscode-${k}: ${v};`).join(' ');
const outDir = path.join(root, 'docs/images');
fs.mkdirSync(outDir, { recursive: true });

const shots = [
  { file: 'overview-dark.png', tab: 'overview', height: 1330 },
  { file: 'skills-dark.png', tab: 'project', height: 900, selected: selected.id },
  { file: 'commands-dark.png', tab: 'commands', height: 1000 },
  { file: 'map-dark.png', tab: 'map', height: 900 },
  { file: 'audit-dark.png', tab: 'audit', height: 2130 },
  { file: 'team-dark.png', tab: 'team', height: 1000, width: 1440 },
];
for (const shot of shots) {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToUrl(path.join(root, 'dist/codicons/codicon.css'))}">
<link rel="stylesheet" href="${pathToUrl(path.join(root, 'media/dashboard.css'))}">
<style>html { ${vars} } body { background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); margin: 0; padding: 0 20px; }</style>
</head><body class="vscode-dark">
<div id="app"></div>
<script>
  const persisted = ${JSON.stringify({ tab: shot.tab, selected: shot.selected })};
  window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => persisted, setState() {} });
</script>
<script src="${pathToUrl(path.join(root, 'dist/webview.js'))}"></script>
<script>for (const m of ${JSON.stringify(replay).replace(/</g, '\\u003c')}) window.postMessage(m, '*');</script>
</body></html>`;
  const page = path.join(tmp, `${shot.tab}.html`);
  fs.writeFileSync(page, html);
  execFileSync(chrome, [
    '--headless=new',
    `--user-data-dir=${path.join(tmp, 'chrome-profile')}`,
    '--disable-gpu',
    '--hide-scrollbars',
    '--allow-file-access-from-files',
    '--virtual-time-budget=3000',
    `--window-size=${shot.width ?? 1200},${shot.height}`,
    `--screenshot=${path.join(outDir, shot.file)}`,
    pathToUrl(page),
  ], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HOME: realHome } });
  console.log(`docs/images/${shot.file}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);

function pathToUrl(p) {
  return 'file://' + p.split(path.sep).map(encodeURIComponent).join('/');
}
