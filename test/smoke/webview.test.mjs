// Renders the real bundled dashboard (dist/webview.js) in jsdom: every tab,
// key interactions, and compatibility with an older extension host.
// Run after the build:  npm run test:smoke
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const bundle = fs.readFileSync(path.join(root, 'dist/webview.js'), 'utf8');
const BUILD_ID = /buildId !== "([a-z0-9]+)"/.exec(bundle)?.[1];

const prov = (id, displayName, duplicateNames = []) => ({ id, displayName, docsUrl: 'https://example.com', visibleSkills: 2, duplicateNames, disableHint: 'Toggle it.' });
const loc = (id, label, scope, readers, extra = {}) => ({ id, path: '/x/' + id, label, scope, readers, readOnly: false, exists: true, skillCount: 1, ignoredEntries: [], ...extra });
const skill = (id, name, locationId, locationLabel, scope, visibleTo, extra = {}) => ({
  id, name, dirName: name, description: `${name} does things.`, dir: `/x/${locationId}/${name}`, displayDir: `${locationLabel}/${name}`, realDir: '', isSymlink: false,
  locationId, locationLabel, scope, visibleTo, frontmatter: [['name', name]], issues: [], readOnly: false, fixes: [], skillMdLines: 3, ...extra,
});

function fixture() {
  const dup = (a) => [{ severity: 'warning', code: `duplicate:${a}`, message: `${a} sees 2 different skills named "deploy".` }];
  return {
    buildId: BUILD_ID,
    scannedAt: '2026-10-19T10:00:00Z',
    host: { appName: 'Cursor', agentId: 'cursor' },
    agents: { 'claude-code': { installed: true, evidence: ['~/.claude.json'] }, cursor: { installed: true, evidence: ['built into this editor'] }, codex: { installed: false, evidence: [] }, copilot: { installed: true, evidence: ['~/.copilot'] } },
    trusted: true, githubSignedIn: false, hasWorkspace: true,
    providers: [prov('claude-code', 'Claude Code'), prov('cursor', 'Cursor', ['deploy']), prov('codex', 'Codex'), prov('copilot', 'GitHub Copilot', ['deploy'])],
    locations: [
      loc('wa', '.agents/skills', 'workspace', ['cursor', 'codex', 'copilot']),
      loc('wc', '.claude/skills', 'workspace', ['claude-code', 'cursor', 'copilot']),
      loc('wx', '.codex/skills', 'workspace', ['cursor'], { exists: false, skillCount: 0 }),
      loc('pl', 'plugin dev', 'global', ['claude-code'], { origin: 'plugin', namespace: 'dev', readOnly: true }),
      loc('gc', '~/.claude/skills', 'global', ['claude-code', 'cursor', 'copilot'], { skippedSynced: 1, skippedSyncedBuckets: [{ bucket: '11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222', path: '/x', skills: ['docs'], lastSynced: '2026-09-19T00:00:00Z' }] }),
    ],
    merges: [{ id: 'm1', name: 'deploy', scope: 'workspace', verdict: 'unify-versions', identical: false, seenTwiceBy: ['copilot', 'cursor'], stillTwiceBy: ['copilot', 'cursor'], keep: ['d1', 'd2'], remove: [],
      copies: [{ skillId: 'd1', displayDir: '.agents/skills/deploy', locationLabel: '.agents/skills', readers: ['cursor', 'codex', 'copilot'], writable: true, version: 0, changedFiles: 0 }, { skillId: 'd2', displayDir: '.claude/skills/deploy', locationLabel: '.claude/skills', readers: ['claude-code', 'cursor', 'copilot'], writable: true, version: 1, changedFiles: 1 }] }],
    skills: [
      skill('d1', 'deploy', 'wa', '.agents/skills', 'workspace', ['cursor', 'codex', 'copilot'], { issues: dup('cursor'), contentId: 'a' }),
      skill('d2', 'deploy', 'wc', '.claude/skills', 'workspace', ['claude-code', 'cursor', 'copilot'], { issues: dup('cursor'), contentId: 'b' }),
      skill('n1', 'needs-fix', 'wa', '.agents/skills', 'workspace', ['cursor', 'codex', 'copilot'], {
        issues: [{ severity: 'warning', code: 'name-mismatch', message: 'name does not match the folder.' }],
        fixes: [{ id: 'set-name-to-folder', codes: ['name-mismatch'], label: 'Set name to "needs-fix"', detail: 'Change name.' }],
      }),
      skill('g1', 'docs', 'gc', '~/.claude/skills', 'global', ['claude-code', 'cursor', 'copilot'], { readOnly: true, managed: 'synced', readOnlyReason: 'Synced from claude.ai' }),
      skill('g2', 'checklist', 'gc', '~/.claude/skills', 'global', ['claude-code', 'cursor', 'copilot'], { toggles: { claude: { value: 'name-only', from: 'user' }, codex: { enabled: true }, modelInvocation: true, userInvocable: true } }),
      skill('p1', 'checklist', 'pl', 'plugin dev', 'global', ['claude-code'], { namespace: 'dev', readOnly: true, readOnlyReason: 'Installed by a plugin' }),
    ],
  };
}

function mount(persisted = null) {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', { runScripts: 'outside-only' });
  const sent = []; // postMessage structured-clones: compare plain JSON
  dom.window.acquireVsCodeApi = () => ({ postMessage: (m) => sent.push(JSON.parse(JSON.stringify(m))), getState: () => persisted, setState: () => {} });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.eval(bundle);
  const doc = dom.window.document;
  const post = (data) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
  const click = (text, scope = doc) => {
    const b = [...scope.querySelectorAll('button')].find((x) => (typeof text === 'string' ? x.textContent.trim() === text : text.test(x.textContent)));
    assert.ok(b, `button ${text} exists`);
    b.click();
  };
  return { dom, doc, sent, post, click, errors: () => sent.filter((m) => m.type === 'clientError') };
}

test('every tab renders the fixture without errors', () => {
  for (const tab of ['overview', 'project', 'global', 'commands', 'map', 'config', 'audit', 'install', 'team']) {
    const { doc, post, errors } = mount({ tab });
    post({ type: 'state', state: fixture() });
    assert.deepEqual(errors(), [], `${tab}: no render errors`);
    assert.ok(!doc.body.textContent.includes('Scanning skill folders'), `${tab}: left the loading state`);
    assert.equal(doc.querySelector('.banner.warn')?.textContent.includes('extension was updated') ?? false, false, `${tab}: no stale-build banner`);
  }
});

test('commands tab: asks the host for the list, shows it and copies a command', () => {
  const { doc, sent, post, click, errors } = mount({ tab: 'commands' });
  post({ type: 'state', state: fixture() });
  assert.ok(sent.some((m) => m.type === 'getCommands'), 'requested the commands');
  const command = (name, source, extra = {}) => ({ command: name, aliases: [], source, modelInvocable: true, issues: [], ...extra });
  post({
    type: 'commands',
    commands: {
      commands: [command('/checklist', 'personal-skill', { skillId: 'g2', description: 'Runs the checklist.' }), command('/dev:checklist', 'plugin-skill', { plugin: 'dev' })],
      claudeOnly: [],
      plugins: [{ id: 'dev@local', name: 'dev', enabled: true, commandCount: 1, issues: [] }],
      notInClaude: [],
      issues: [],
      claudeScanned: true,
      folders: { personalCommands: '~/.claude/commands', plugins: '~/.claude/plugins' },
      agents: [
        { agent: 'cursor', agentName: 'Cursor', scanned: true, commands: [], notTypeable: [], folders: ['.cursor/commands'] },
        {
          agent: 'codex', agentName: 'Codex', scanned: true, notTypeable: [], folders: ['~/.codex/prompts'],
          commands: [
            { command: '$lint', source: 'skill', scope: 'user', modelInvocable: true, sameNameAs: [], issues: [], skillId: 'g2' },
            { command: '/prompts:draftpr', source: 'custom-prompt', scope: 'user', modelInvocable: true, deprecated: 'Codex custom prompts are deprecated: move it to a skill.', file: '/h/.codex/prompts/draftpr.md', sameNameAs: [], issues: [] },
          ],
        },
        { agent: 'copilot', agentName: 'GitHub Copilot', scanned: false, commands: [], notTypeable: [], folders: [] },
      ],
    },
  });
  assert.deepEqual(errors(), []);
  assert.deepEqual([...doc.querySelectorAll('.cmd-name')].map((element) => element.textContent), ['/checklist', '/dev:checklist']);
  assert.match(doc.querySelector('nav.tabs').textContent, /Commands \(2\)/);
  click('Copy', doc.querySelector('.cmd'));
  assert.deepEqual(sent.at(-1), { type: 'copyCommand', command: '/checklist' });

  // Another agent: its own list, intro and folders.
  assert.deepEqual([...doc.querySelectorAll('.agent-picker .seg')].map((element) => element.textContent), ['Claude Code (2)', 'Cursor (0)', 'Codex (2)', 'GitHub Copilot (0)']);
  click('Codex (2)');
  assert.deepEqual([...doc.querySelectorAll('.cmd-name')].map((element) => element.textContent), ['$lint', '/prompts:draftpr']);
  assert.match(doc.querySelector('.commands .intro').textContent, /\$name/);
  assert.match(doc.querySelector('nav.tabs').textContent, /Commands \(2\)/);
  assert.ok(doc.querySelector('.chip[title*="deprecated"]'), 'the custom prompt is marked as the older format');
  click('Open', doc.querySelectorAll('.cmd')[1]);
  assert.deepEqual(sent.at(-1), { type: 'openCommandFile', file: '/h/.codex/prompts/draftpr.md' });
  click('GitHub Copilot (0)');
  assert.match(doc.querySelector('.banner.warn').textContent, /left out of skillsManager\.providers/);
  assert.deepEqual(errors(), []);
});

test('overview: To do lists the conflict and the fix, and buttons post the right actions', () => {
  const { doc, sent, post, click } = mount({ tab: 'overview' });
  post({ type: 'state', state: fixture() });
  const todo = doc.querySelector('.todo').textContent;
  assert.match(todo, /needs-fix — 1 fixable problem/);
  assert.match(todo, /deploy — Cursor, GitHub Copilot see 2 different versions/);
  click('Fix…', doc.querySelector('.todo'));
  assert.deepEqual(sent.at(-1), { type: 'fix', skillId: 'n1' });
  // Codex is not detected → hidden from the matrix until "Show all".
  assert.ok(![...doc.querySelectorAll('.matrix th')].some((th) => th.textContent.includes('Codex')));
  click('Show all');
  assert.ok([...doc.querySelectorAll('.matrix th')].some((th) => th.textContent.includes('Codex')));
  // Empty folders fold away.
  assert.ok(!doc.querySelector('.matrix').textContent.includes('.codex/skills'));
  click(/Show 1 empty folder/);
  assert.ok(doc.querySelector('.matrix').textContent.includes('.codex/skills'));
});

test('project list groups duplicates; detail offers Use this copy and the fix', () => {
  const { doc, sent, post, click } = mount({ tab: 'project' });
  post({ type: 'state', state: fixture() });
  const groups = doc.querySelectorAll('.group');
  assert.equal(groups.length, 1);
  assert.match(groups[0].textContent, /deploy2 copies/);
  click(/deploy/, groups[0]);
  assert.equal(doc.querySelectorAll('.group .row.child').length, 2);
  click(/\.claude\/skills/, doc.querySelector('.group-children'));
  assert.equal(sent.findLast((m) => m.type === 'getDetail').skillId, 'd2');
  click('Use this copy…');
  assert.deepEqual(sent.at(-1), { type: 'chooseCopy', skillId: 'd2' });
  click(/needs-fix/, doc.querySelector('.list'));
  click('Set name to "needs-fix"');
  assert.deepEqual(sent.at(-1), { type: 'fix', skillId: 'n1', fixId: 'set-name-to-folder' });
});

test('global tab explains the other claude.ai account and offers Add to project', () => {
  const { doc, sent, post, click } = mount({ tab: 'global', selected: 'g2' });
  post({ type: 'state', state: fixture() });
  assert.match(doc.querySelector('.synced-notice').textContent, /1 synced skill from another claude\.ai account is not listed/);
  click('Add to project…');
  assert.deepEqual(sent.at(-1), { type: 'addToProject', skillId: 'g2' });
  // A plugin skill with the same name is a different skill (dev:checklist), not a second copy.
  assert.equal(doc.querySelectorAll('.group').length, 0);
  assert.ok([...doc.querySelectorAll('.list .name')].some((n) => n.textContent === 'dev:checklist'));
  click('Move to backup…');
  assert.deepEqual(sent.at(-1), { type: 'archiveSynced', bucket: '11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222' });
});

test('map: coverage gaps offer Copy to; diagram highlights on hover', () => {
  const { doc, dom, sent, post, click } = mount({ tab: 'map', mapScope: 'project' });
  post({ type: 'state', state: fixture() });
  click(/^Copy to /);
  assert.equal(sent.at(-1).type, 'copyTo');
  const agent = [...doc.querySelectorAll('svg .node.agent')].find((g) => g.textContent.includes('Claude Code'));
  agent.dispatchEvent(new dom.window.Event('mouseenter'));
  assert.ok(doc.querySelector('svg.flow').classList.contains('focused'));
  assert.ok([...doc.querySelectorAll('svg .node.hl text')].some((t) => t.textContent === 'deploy'));
});

test('an extension host from an older build still renders and asks to reload', () => {
  const { doc, sent, post, click, errors } = mount({ tab: 'project' });
  const old = fixture();
  for (const k of ['buildId', 'host', 'agents', 'merges']) delete old[k];
  for (const s of old.skills) delete s.fixes;
  post({ type: 'state', state: old });
  assert.deepEqual(errors(), []);
  assert.match(doc.querySelector('.banner.warn').textContent, /extension was updated/);
  click('Reload Window');
  assert.deepEqual(sent.at(-1), { type: 'reloadWindow' });
});

test('selecting a skill keeps the list scroll position', () => {
  const { dom, doc, post } = mount({ tab: 'project' });
  const store = new WeakMap();
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTop', { get() { return store.get(this) ?? 0; }, set(v) { store.set(this, v); }, configurable: true });
  post({ type: 'state', state: fixture() });
  doc.querySelector('.list').scrollTop = 300;
  [...doc.querySelectorAll('.list > .row')].at(-1).click();
  assert.equal(doc.querySelector('.list').scrollTop, 300);
});

test('install → browse catalog: lists a collection, filters, and Install hands the URL to the review flow', () => {
  const { doc, sent, post, click } = mount({ tab: 'install' });
  post({ type: 'state', state: fixture() });
  post({ type: 'catalogSources', sources: [{ id: 'acme/skills', title: 'Acme', blurb: 'Acme skills.' }, { id: 'other/repo', title: 'Other', blurb: '' }] });
  assert.deepEqual(sent.filter((m) => m.type === 'catalogList'), [{ type: 'catalogList', sourceId: 'acme/skills', force: false }], 'first collection requested once');
  const sk = (name, extra = {}) => ({ sourceId: 'acme/skills', owner: 'acme', repo: 'skills', dir: `skills/${name}`, name, description: `${name} helper`, url: `https://github.com/acme/skills/tree/main/skills/${name}`, installedIn: [], ...extra });
  post({ type: 'catalogSkills', sourceId: 'acme/skills', truncated: false, skills: [sk('pdf', { installed: 'same-source', installedIn: ['~/.agents/skills'] }), sk('deploy')] });
  assert.equal(doc.querySelectorAll('.cat-card').length, 2);
  assert.match(doc.querySelector('.cat-card').textContent, /pdfinstalled/);
  const q = doc.getElementById('catalog-q');
  q.value = 'deploy';
  q.dispatchEvent(new doc.defaultView.Event('input'));
  assert.equal(doc.querySelectorAll('.cat-card').length, 1);
  click('Install…', doc.querySelector('.cat-card'));
  assert.deepEqual(sent.at(-1), { type: 'inspect', url: 'https://github.com/acme/skills/tree/main/skills/deploy' });
  assert.ok(doc.getElementById('url'), 'switched to the URL flow');
  // Not signed in: searching all of GitHub asks for a sign-in instead.
  click('From a URL');
  click('Browse catalog');
  click('Sign in to search GitHub');
  assert.equal(sent.at(-1).type, 'signIn');
});

test('per-agent switches post each agent own mechanism', () => {
  const { doc, sent, post, click } = mount({ tab: 'global', selected: 'g2' });
  post({ type: 'state', state: fixture() });
  const rows = [...doc.querySelectorAll('.switch-row')];
  assert.match(rows[0].textContent, /Claude Code.*from user settings/);
  assert.ok(doc.querySelector('.list').textContent.includes('Claude: limited'), 'list shows the limited state');
  click('Off', rows[0]);
  assert.deepEqual(sent.at(-1), { type: 'setToggle', skillId: 'g2', agent: 'claude', value: 'off' });
  const fm = rows.find((r) => /Cursor & Copilot/.test(r.textContent));
  click('Only /name', fm);
  assert.deepEqual(sent.at(-1), { type: 'setToggle', skillId: 'g2', agent: 'frontmatter', mode: 'manual' });
});

test('config tab: sections per kind, MCP servers with names only, duplicates flagged, open posts the id', () => {
  const { doc, sent, post, click, errors } = mount({ tab: 'config' });
  const state = fixture();
  state.customizations = {
    items: [
      { id: '0', kind: 'instructions', displayPath: '~/repo/CLAUDE.md', scope: 'project', agents: ['claude-code', 'copilot'], title: 'CLAUDE.md' },
      { id: '1', kind: 'rule', displayPath: '~/repo/.cursor/rules/react.mdc', scope: 'project', agents: ['cursor'], title: 'react.mdc', description: 'React rules', deletable: true },
      { id: '2', kind: 'mcp', displayPath: '~/repo/.mcp.json', scope: 'project', agents: ['claude-code', 'copilot'], title: '.mcp.json', mcpFlavor: 'claude', servers: [{ name: 'github', transport: 'http', url: 'https://api.example.com/mcp', envKeys: [], headerKeys: ['Authorization'], enabled: true }] },
      { id: '3', kind: 'mcp', displayPath: '~/.codex/config.toml', scope: 'user', agents: ['codex'], title: 'config.toml', mcpFlavor: 'codex', servers: [{ name: 'docs', transport: 'stdio', command: 'docs-mcp', envKeys: [], headerKeys: [], enabled: true }] },
      { id: '4', kind: 'mcp', displayPath: '~/.claude.json', scope: 'user', agents: ['claude-code'], title: '.claude.json', readOnlyReason: 'Use claude mcp.', servers: [{ name: 'gh', transport: 'stdio', command: 'gh-mcp', envKeys: [], headerKeys: [], enabled: true }] },
    ],
    mcpDuplicates: [{ agent: 'claude-code', name: 'github', files: ['~/repo/.mcp.json', '~/.claude.json'] }],
  };
  state.agents.codex = { installed: true, evidence: ['~/.codex'] };
  post({ type: 'state', state });
  assert.deepEqual(errors(), []);
  const text = doc.body.textContent;
  assert.match(text, /Instructions1/);
  assert.match(text, /React rules/);
  assert.match(text, /header Authorization/);
  assert.match(doc.querySelector('.banner.warn').textContent, /Claude Code: github/);
  click('react.mdc');
  assert.deepEqual(sent.at(-1), { type: 'openCustomization', id: '1' });

  // Edit controls: create, delete, MCP add / remove / Codex toggle; none for read-only files.
  click('New…', doc.querySelectorAll('section.panel')[1]);
  assert.deepEqual(sent.at(-1), { type: 'newCustomization', kind: 'rule' });
  doc.querySelector('[aria-label^="Delete react.mdc"]').click();
  assert.deepEqual(sent.at(-1), { type: 'deleteCustomization', id: '1' });
  click('Add server…');
  assert.deepEqual(sent.at(-1), { type: 'mcpAdd' });
  doc.querySelector('[aria-label="Remove github from this file"]').click();
  assert.deepEqual(sent.at(-1), { type: 'mcpRemove', id: '2', name: 'github' });
  doc.querySelector('[aria-label^="Edit github"]').click();
  assert.deepEqual(sent.at(-1), { type: 'mcpEdit', id: '2', name: 'github' });
  assert.equal(doc.querySelector('[aria-label^="Edit gh"]'), null, '~/.claude.json has no edit button');
  doc.querySelector('[aria-label="Disable docs in Codex"]').click();
  assert.deepEqual(sent.at(-1), { type: 'mcpToggle', id: '3', name: 'docs', enabled: false });
  assert.equal(doc.querySelector('[aria-label="Remove gh from this file"]'), null, '~/.claude.json has no remove button');
  assert.match(text, /Use claude mcp\./);
  assert.equal(doc.querySelector('[aria-label^="Delete CLAUDE.md"]'), null, 'instructions are not deletable');
});

test('install step 3: two recommended destinations, other folders only on request, no pointless new folders', () => {
  const { doc, sent, post, click } = mount({ tab: 'install', installMode: 'url' });
  post({ type: 'state', state: fixture() });
  post({ type: 'inspection', inspection: { owner: 'acme', repo: 'skills', ref: 'main', commit: 'c'.repeat(40), subpath: '', url: 'https://github.com/acme/skills', notes: [], candidates: [{ id: 'c1', repoDir: 'skills/x', installName: 'x', fileCount: 1, files: ['SKILL.md'], skipped: [], totalBytes: 10, issues: [], findings: [], skillMdPreview: '', installable: true }] } });
  post({ type: 'staged', staged: [{ candidateId: 'c1', installName: 'x', fileCount: 1, bytes: 10, findings: [] }] });
  const cards = [...doc.querySelectorAll('.target-card')];
  assert.deepEqual(cards.map((c) => c.querySelector('.target-title').textContent.trim()), ['This project', 'All my projects']);
  // Project: .claude/skills reaches Claude, Cursor and Copilot (the installed agents) → recommended over .agents/skills.
  assert.match(cards[0].textContent, /\.claude\/skills/);
  assert.ok(!doc.querySelector('.target-choice').textContent.includes('new folder'), 'no "new folder" noise by default');
  click(/^ ?All my projects/, doc.querySelector('.target-choice'));
  click('Install…');
  assert.deepEqual(sent.at(-1), { type: 'install', locationId: 'gc' });
  click(/Choose another folder/);
  const rows = [...doc.querySelectorAll('.target-row')].map((r) => r.textContent);
  assert.ok(rows.some((r) => r.includes('.agents/skills')), 'existing folders are offered');
  assert.ok(!rows.some((r) => r.includes('.codex/skills')), 'a new folder that adds no installed agent is not offered');
});

test('skills list: skills from the same plugin / source collapse into one bundle', () => {
  const { doc, post, click, errors } = mount({ tab: 'global', selected: 'g2' });
  const state = fixture();
  const plug = (id, name) => skill(id, name, 'pl', 'plugin agent-skills', 'global', ['claude-code'], { namespace: 'agent-skills', readOnly: true });
  state.skills.push(plug('a1', 'tdd'), plug('a2', 'debugging'), plug('a3', 'code-review'), skill('g3', 'pdf', 'gc', '~/.claude/skills', 'global', ['claude-code'], { readOnly: true, managed: 'synced' }));
  post({ type: 'state', state });
  assert.deepEqual(errors(), []);
  const heads = () => [...doc.querySelectorAll('.bundle-head .name')].map((n) => n.textContent);
  assert.deepEqual(heads(), ['agent-skills', 'claude.ai'], 'one bundle per source; the single "dev" plugin skill stays loose');
  assert.match(doc.querySelector('.bundle').textContent, /3 skills.*code-review · debugging · tdd/s);
  assert.equal(doc.querySelectorAll('.bundle-children').length, 0, 'collapsed by default');
  click(/agent-skills/);
  assert.equal(doc.querySelectorAll('.bundle.open .bundle-children .row').length, 3);
  // Flat list toggle.
  doc.querySelector('[aria-label="Group by source"]').click();
  assert.deepEqual(heads(), []);
  assert.ok(doc.body.textContent.includes('code-review'));
});

test('opening or closing a bundle keeps the list scroll position', () => {
  const { dom, doc, post } = mount({ tab: 'global', selected: 'g2' });
  const store = new WeakMap();
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTop', { get() { return store.get(this) ?? 0; }, set(v) { store.set(this, v); }, configurable: true });
  // Like Chromium: emptying a scroll container resets its scroll to 0.
  const replace = dom.window.Element.prototype.replaceChildren;
  dom.window.Element.prototype.replaceChildren = function (...nodes) { store.delete(this); return replace.apply(this, nodes); };
  const state = fixture();
  for (let i = 0; i < 3; i++) state.skills.push(skill(`a${i}`, `s${i}`, 'pl', 'plugin agent-skills', 'global', ['claude-code'], { namespace: 'agent-skills', readOnly: true }));
  post({ type: 'state', state });
  doc.querySelector('.list').scrollTop = 400;
  doc.querySelector('.bundle-head').click();
  assert.ok(doc.querySelector('.bundle.open'));
  assert.equal(doc.querySelector('.list').scrollTop, 400, 'open keeps scroll');
  doc.querySelector('.bundle-head').click();
  assert.equal(doc.querySelector('.list').scrollTop, 400, 'close keeps scroll');
});

function auditFixture(extra = {}) {
  const hook = (event, command, extraHook = {}) => ({ event, type: 'command', command, ...extraHook });
  return {
    builtAt: '2026-12-03T10:00:00Z',
    findings: [
      { id: '0', fingerprint: 'f0', origin: 'yours', severity: 'high', code: 'remote-script', subject: 'hook', name: 'sessionStart', displayPath: '~/.cursor/hooks.json', agents: ['cursor'], message: 'Downloads a script and runs it.', advice: 'Download the script once, read it.', evidence: 'curl https://x.sh | bash', openId: '0', actions: ['open-line'] },
      { id: '1', fingerprint: 'f1', origin: 'yours', severity: 'warning', code: 'unpinned-package', subject: 'mcp', name: 'mem', displayPath: '.mcp.json', agents: ['claude-code'], message: 'Fetches the newest package.', advice: 'Pin a version.', evidence: 'npx -y @mcp/memory', openId: '1', actions: ['open-line', 'pin-version'] },
      { id: '2', fingerprint: 'f2', origin: 'yours', severity: 'info', code: 'contains-code', subject: 'skill', name: 'checklist', displayPath: '~/.claude/skills/checklist', agents: ['claude-code'], message: 'Contains 1 script.', advice: 'Read the scripts once.', skillId: 'g2', openId: '2', actions: ['show-scripts'] },
      { id: '3', fingerprint: 'f3', origin: 'plugin', severity: 'info', code: 'plugin-bin', subject: 'plugin', name: 'kit', displayPath: '~/.claude/plugins/kit', agents: ['claude-code'], message: 'Adds 1 program.', advice: 'Check what the programs do.', actions: ['copy-disable-plugin'] },
      { id: '4', fingerprint: 'f4', origin: 'provided', severity: 'info', originalSeverity: 'high', code: 'remote-exec', subject: 'skill', name: 'origin', displayPath: '~/.cursor/skills-cursor/origin', agents: ['cursor'], message: 'SKILL.md line 41: Downloads remote code.', advice: 'Read SKILL.md at that line.', actions: ['open-line'] },
    ],
    reviewed: [
      { id: '5', fingerprint: 'f5', origin: 'yours', severity: 'info', code: 'html-comment', subject: 'skill', name: 'notes', displayPath: '~/.claude/skills/notes', agents: ['claude-code'], message: 'HTML comment.', advice: 'Read it.', actions: [] },
    ],
    plugins: [
      { id: 'kit@local', name: 'kit', version: '1.0.0', enabled: true, openId: '3', skills: ['kit:review'], commands: [], agents: ['checker'], hooks: [hook('Stop', 'say done')], mcpServers: [{ name: 'mem' }], binFiles: ['kit-tool'], notes: [], sameNameServers: ['mem'] },
    ],
    hooks: [
      { id: '0', displayPath: '~/.cursor/hooks.json', scope: 'user', agents: ['cursor'], hooks: [hook('sessionStart', 'curl https://x.sh | bash')] },
      { id: '4', displayPath: '.claude/settings.json', scope: 'project', agents: ['claude-code', 'copilot'], hooks: [hook('PostToolUse', 'npm run lint', { matcher: 'Edit' })] },
    ],
    context: [
      { agent: 'claude-code', agentName: 'Claude Code', skillCount: 3, skillChars: 400, skillsLeftOut: 1, alwaysLoaded: [{ label: 'CLAUDE.md', displayPath: 'CLAUDE.md', chars: 1200 }], onDemand: { count: 1, chars: 80 }, mcpServers: 2, totalChars: 1600, estimatedTokens: 400, limits: ['Skill list: up to 1%.'] },
    ],
    snapshot: { added: [], removed: [], changed: [], current: 12 },
    unify: { moves: [{ name: 'lint', from: '.claude/skills', linkBack: true, agentsGained: ['Codex'] }], skipped: [{ name: 'deploy', displayDir: '.claude/skills/deploy', reason: '.agents/skills already has a "deploy".' }] },
    ...extra,
  };
}

test('audit tab: asks the host, shows findings, context, plugins and one source of truth; buttons post actions', () => {
  const { doc, sent, post, click, errors } = mount({ tab: 'audit' });
  post({ type: 'state', state: fixture() });
  assert.ok(sent.some((m) => m.type === 'getAudit'), 'requested the review');
  assert.match(doc.body.textContent, /Reviewing what your agents load/);
  post({ type: 'audit', audit: auditFixture() });
  assert.deepEqual(errors(), []);
  assert.match(doc.querySelector('nav.tabs').textContent, /Audit \(1\)/, 'high findings counted on the tab');
  assert.deepEqual([...doc.querySelectorAll('.audit-finding')].map((row) => row.className.match(/sev-row-(\w+)/)[1]), ['high', 'warning', 'info', 'info', 'info']);
  const summary = doc.querySelector('.audit-summary').textContent;
  assert.match(summary, /2 finding\(s\) to look at/);
  assert.match(summary, /Your setup: 1 high · 1 to check · 1 info/);
  assert.match(summary, /Built into your agents, synced or set by your organization: 1 info/);
  assert.match(summary, /Reviewed: 1/);
  const groups = [...doc.querySelectorAll('details.audit-group')].map((details) => [details.querySelector('summary').textContent, details.open]);
  assert.deepEqual(groups.filter(([title]) => /^(Your setup|Plugins|Built into)/.test(title)).map(([title, open]) => [title.split(' · ')[0], open]), [
    ['Your setup', true],
    ['Plugins you installed', true],
    ['Built into your agents, synced or set by your organization', false],
  ], 'what ships with the agents starts folded');
  assert.match(doc.body.textContent, /High in your own files/);
  assert.match(doc.querySelector('.audit-finding .audit-advice').textContent, /What to do: Download the script once/);
  click('Pin version…');
  assert.deepEqual(sent.at(-1), { type: 'findingAction', id: '1', action: 'pin-version' });
  click('Show scripts');
  assert.deepEqual(sent.at(-1), { type: 'findingAction', id: '2', action: 'show-scripts' });
  click('Copy disable command');
  assert.deepEqual(sent.at(-1), { type: 'findingAction', id: '3', action: 'copy-disable-plugin' });
  click('Mark as reviewed', doc.querySelector('.audit-finding'));
  assert.deepEqual(sent.at(-1), { type: 'markReviewed', ids: ['0'] });
  click('Mark these 1 as reviewed');
  assert.deepEqual(sent.at(-1), { type: 'markReviewed', ids: ['2'] });
  click('Show again');
  assert.deepEqual(sent.at(-1), { type: 'unmarkReviewed', fingerprint: 'f5' });
  assert.match(doc.querySelector('.audit-finding .audit-evidence').textContent, /curl https:\/\/x\.sh \| bash/);
  click('~/.cursor/hooks.json', doc.querySelector('.audit-finding'));
  assert.deepEqual(sent.at(-1), { type: 'openAuditFile', id: '0' });
  click('Copy as Markdown');
  assert.deepEqual(sent.at(-1), { type: 'copyAuditReport' });
  assert.match(doc.querySelector('.audit-context').textContent, /≈ 400/);
  assert.match(doc.querySelector('.audit-context').textContent, /\+1 only when you type them/);
  assert.match(doc.body.textContent, /Programs on the Bash PATH \(1\): kit-tool/);
  assert.match(doc.body.textContent, /Same MCP server name as in your own config: mem/);
  assert.match(doc.body.textContent, /lint · \.claude\/skills → \.agents\/skills \(a link stays in \.claude\/skills\) · now also Codex/);
  click('Move 1…');
  assert.deepEqual(sent.at(-1), { type: 'unifySkills' });
  click('Take snapshot');
  assert.deepEqual(sent.at(-1), { type: 'takeSnapshot' });
  click('Show skill');
  assert.equal(doc.querySelector('.tab.active').textContent.trim().startsWith('Global'), true, 'Show skill opens the skill in its tab');
  assert.deepEqual(errors(), []);
});

test('audit tab: after a snapshot, added entries offer Undo and changed ones show before → after', () => {
  const { doc, sent, post, click, errors } = mount({ tab: 'audit' });
  post({ type: 'state', state: fixture() });
  const entry = (key, kind, label, extra = {}) => ({ key, kind, label, displayPath: `~/${label}`, agents: ['claude-code'], ...extra });
  post({
    type: 'audit',
    audit: auditFixture({
      snapshot: {
        takenAt: '2026-12-03T09:00:00Z',
        added: [entry('skill:/a', 'skill', 'swarm', { undo: 'remove-skill' }), entry('hook:/b', 'hook', 'PreToolUse', { detail: 'npx tool' })],
        removed: [entry('rule:/c', 'rule', 'old.md')],
        changed: [{ before: entry('mcp:/d', 'mcp', 'gh', { detail: 'gh-mcp' }), now: entry('mcp:/d', 'mcp', 'gh', { detail: 'gh-mcp --all' }) }],
        current: 20,
      },
    }),
  });
  assert.deepEqual(errors(), []);
  assert.match(doc.body.textContent, /4 change\(s\)/);
  click('Remove (to backup)');
  assert.deepEqual(sent.at(-1), { type: 'undoSnapshotEntry', key: 'skill:/a' });
  assert.match(doc.body.textContent, /gh-mcp {2}→ {2}gh-mcp --all/);
  assert.equal([...doc.querySelectorAll('button')].filter((button) => button.textContent === 'Move to backup').length, 0, 'hooks can only be opened, not undone');
  click('Forget');
  assert.deepEqual(sent.at(-1), { type: 'clearSnapshot' });
});

test('config tab: hooks per file with matcher and agents; plugin hooks stay in the Audit tab', () => {
  const { doc, sent, post, errors } = mount({ tab: 'config' });
  post({ type: 'state', state: fixture() });
  assert.ok(sent.some((m) => m.type === 'getAudit'), 'config asks for the hooks too');
  post({ type: 'audit', audit: auditFixture({ hooks: [...auditFixture().hooks, { id: '9', displayPath: '~/.claude/plugins/kit/hooks/hooks.json', scope: 'plugin', agents: ['claude-code'], hooks: [{ event: 'Stop', type: 'command', command: 'x' }] }] }) });
  assert.deepEqual(errors(), []);
  const hooksSection = [...doc.querySelectorAll('section.panel')].find((section) => section.querySelector('h2')?.textContent.includes('Hooks'));
  assert.ok(hooksSection, 'a Hooks section');
  assert.match(hooksSection.querySelector('h2').textContent, /Hooks2/);
  assert.match(hooksSection.textContent, /PostToolUseEditnpm run lint/);
  assert.ok(!hooksSection.textContent.includes('plugins/kit'), 'plugin hook files are not listed here');
});
