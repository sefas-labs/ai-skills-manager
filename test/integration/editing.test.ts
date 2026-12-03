import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  addMcpServer,
  createFromTemplate,
  deleteToBackup,
  editMcpServer,
  hasJsonComments,
  isManagedByAgent,
  joinArgs,
  mcpEntry,
  readMcpServer,
  removeMcpServer,
  setCodexMcpEnabled,
  splitArgs,
  templatePath,
  validateServer,
} from '../../src/core/editing';
import { tempDir } from '../helpers/fsFixture';

test('splitArgs handles simple shell quoting', () => {
  assert.deepEqual(splitArgs(`-y "@scope/pkg x" 'a b' c\\ d`), ['-y', '@scope/pkg x', 'a b', 'c\\', 'd']);
  assert.deepEqual(splitArgs('  '), []);
  assert.deepEqual(splitArgs('"say \\"hi\\""'), ['say "hi"']);
});

test('hasJsonComments ignores slashes inside strings', () => {
  assert.equal(hasJsonComments('{"url":"https://x.dev/a"}'), false);
  assert.equal(hasJsonComments('{\n // c\n "a":1}'), true);
  assert.equal(hasJsonComments('{"a":1 /* c */}'), true);
});

test('validateServer: names, commands and URLs', () => {
  assert.doesNotThrow(() => validateServer({ name: 'gh', transport: 'stdio', command: 'npx' }));
  assert.doesNotThrow(() => validateServer({ name: 'local', transport: 'http', url: 'http://localhost:3000/mcp' }));
  assert.throws(() => validateServer({ name: 'a b', transport: 'stdio', command: 'npx' }), /Server names/);
  assert.throws(() => validateServer({ name: '__proto__', transport: 'stdio', command: 'npx' }), /Server names/);
  assert.throws(() => validateServer({ name: 'x', transport: 'stdio', command: '  ' }), /command/);
  assert.throws(() => validateServer({ name: 'x', transport: 'stdio', command: 'a\nb' }), /command/);
  assert.throws(() => validateServer({ name: 'x', transport: 'http', url: 'http://evil.example/mcp' }), /https/);
  assert.throws(() => validateServer({ name: 'x', transport: 'http', url: 'nope' }), /valid URL/);
});

test('templates: path checks, create never overwrites, delete goes to backup', async () => {
  const root = await tempDir();
  const base = { workspace: path.join(root, 'ws'), home: path.join(root, 'home') };
  assert.throws(() => templatePath('claude-rule', 'project', '../x', base), /letters/);
  assert.throws(() => templatePath('cursor-rule', 'user', 'x', base), /no user location/);
  assert.throws(() => templatePath('claude-rule', 'project', 'x', { home: base.home }), /no project location/);
  assert.equal(templatePath('copilot-agent', 'project', 'reviewer', base), path.join(base.workspace, '.github/agents/reviewer.agent.md'));

  const file = await createFromTemplate('claude-agent', 'project', 'reviewer', base);
  assert.equal(file, path.join(base.workspace, '.claude/agents/reviewer.md'));
  assert.match(await fs.readFile(file, 'utf8'), /^---\nname: reviewer\n/);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o644);
  await assert.rejects(createFromTemplate('claude-agent', 'project', 'reviewer', base), /already exists/);

  const backups = path.join(root, 'backups');
  const moved = await deleteToBackup(file, backups);
  assert.equal(await fs.access(file).then(() => true, () => false), false);
  assert.match(await fs.readFile(moved, 'utf8'), /name: reviewer/);
  await assert.rejects(deleteToBackup(file, backups), /no longer exists/);
});

test('MCP JSON: add / remove keeps other keys, backs up, refuses JSONC and duplicates', async () => {
  const root = await tempDir();
  const backups = path.join(root, 'b');
  const file = path.join(root, '.mcp.json');
  // New file: no backup.
  assert.equal(await addMcpServer(file, 'claude', { name: 'gh', transport: 'stdio', command: 'npx', args: ['-y', 'gh-mcp'] }, backups), undefined);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { mcpServers: { gh: { type: 'stdio', command: 'npx', args: ['-y', 'gh-mcp'] } } });

  await fs.writeFile(file, JSON.stringify({ other: 1, mcpServers: { gh: { command: 'npx' } } }));
  const backup = await addMcpServer(file, 'claude', { name: 'docs', transport: 'http', url: 'https://docs.example/mcp' }, backups);
  assert.ok(backup);
  assert.deepEqual(JSON.parse(await fs.readFile(backup!, 'utf8')), { other: 1, mcpServers: { gh: { command: 'npx' } } });
  const after = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(after.other, 1);
  assert.deepEqual(Object.keys(after.mcpServers), ['gh', 'docs']);
  await assert.rejects(addMcpServer(file, 'claude', { name: 'gh', transport: 'stdio', command: 'x' }, backups), /already exists/);

  await removeMcpServer(file, 'claude', 'gh', backups);
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(file, 'utf8')).mcpServers), ['docs']);
  await assert.rejects(removeMcpServer(file, 'claude', 'gh', backups), /is not in/);
  await assert.rejects(removeMcpServer(file, 'claude', 'constructor', backups), /is not in/);

  const vs = path.join(root, 'mcp.json');
  await fs.writeFile(vs, '{\n  // mine\n  "servers": {"a": {"command": "x"}}\n}\n');
  await assert.rejects(removeMcpServer(vs, 'vscode', 'a', backups), /has comments/);
  assert.match(await fs.readFile(vs, 'utf8'), /\/\/ mine/, 'untouched');
  await fs.writeFile(vs, '{"servers": {');
  await assert.rejects(addMcpServer(vs, 'vscode', { name: 'b', transport: 'stdio', command: 'x' }, backups), /not valid JSON/);

  const left = (await fs.readdir(root)).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(left, [], 'no temp files left behind');
});

test('MCP Codex TOML: add, enable/disable, remove only touch that server', async () => {
  const root = await tempDir();
  const backups = path.join(root, 'b');
  const file = path.join(root, 'config.toml');
  const original = ['model = "gpt-5"', '', '[mcp_servers.gh]', 'command = "npx"', '', '[mcp_servers.gh.env]', 'TOKEN = "x"', '', '[profiles.fast]', 'model = "o4"', ''].join('\n');
  await fs.writeFile(file, original);

  await addMcpServer(file, 'codex', { name: 'my.docs', transport: 'http', url: 'https://d.example/mcp' }, backups);
  let text = await fs.readFile(file, 'utf8');
  assert.ok(text.startsWith(original.trimEnd() + '\n\n[mcp_servers."my.docs"]\nurl = "https://d.example/mcp"\n'));
  await assert.rejects(addMcpServer(file, 'codex', { name: 'gh', transport: 'stdio', command: 'x' }, backups), /already exists/);

  await setCodexMcpEnabled(file, 'gh', false, backups);
  text = await fs.readFile(file, 'utf8');
  assert.match(text, /\[mcp_servers\.gh\]\nenabled = false\ncommand = "npx"/);
  await setCodexMcpEnabled(file, 'gh', true, backups);
  assert.match(await fs.readFile(file, 'utf8'), /\[mcp_servers\.gh\]\nenabled = true\n/);

  await removeMcpServer(file, 'codex', 'gh', backups);
  text = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(text, /mcp_servers\.gh|TOKEN/);
  assert.match(text, /^model = "gpt-5"\n\n\[profiles\.fast\]\nmodel = "o4"\n/);
  assert.match(text, /\[mcp_servers\."my\.docs"\]/);
  await removeMcpServer(file, 'codex', 'my.docs', backups);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /my\.docs/);
});

test("~/.claude.json is left to Claude Code's own CLI", () => {
  assert.equal(isManagedByAgent('/h/.claude.json', '/h'), true);
  assert.equal(isManagedByAgent('/h/proj/.mcp.json', '/h'), false);
});

test('MCP entry shape follows each agent\'s documented format', () => {
  const stdio = { name: 'x', transport: 'stdio' as const, command: 'npx', args: ['-y', 'pkg'] };
  const http = { name: 'x', transport: 'http' as const, url: 'https://h.example/mcp' };
  assert.deepEqual(mcpEntry('claude', stdio), { type: 'stdio', command: 'npx', args: ['-y', 'pkg'] });
  assert.deepEqual(mcpEntry('vscode', http), { type: 'http', url: 'https://h.example/mcp' });
  assert.deepEqual(mcpEntry('cursor', stdio), { type: 'stdio', command: 'npx', args: ['-y', 'pkg'] });
  assert.deepEqual(mcpEntry('cursor', http), { url: 'https://h.example/mcp' });
  assert.deepEqual(mcpEntry('copilot-cli', stdio), { type: 'local', command: 'npx', args: ['-y', 'pkg'], tools: ['*'] });
  assert.deepEqual(mcpEntry('copilot-cli', http), { type: 'http', url: 'https://h.example/mcp', tools: ['*'] });
});

test('joinArgs quotes what splitArgs needs to split it back the same way', () => {
  const cases = [['-y', '@scope/pkg'], ['--root', '/path with spaces', ''], ['say "hi"', 'back\\slash', "it's"]];
  for (const args of cases) assert.deepEqual(splitArgs(joinArgs(args)), args, joinArgs(args));
  assert.equal(joinArgs(['-y', 'pkg']), '-y pkg');
});

test('MCP JSON edit: changes the command or URL and the name, keeps env, headers, tools and key order', async () => {
  const dir = await tempDir();
  const backups = path.join(dir, 'backups');
  const file = path.join(dir, 'mcp.json');
  const original = {
    other: true,
    mcpServers: {
      first: { command: 'node', args: ['a.js'] },
      memory: { type: 'stdio', command: 'npx', args: ['-y', 'old-pkg'], env: { TOKEN: 'secret' }, cwd: '/w' },
      last: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' } },
    },
  };
  await fs.writeFile(file, JSON.stringify(original, null, 2));

  assert.deepEqual(await readMcpServer(file, 'claude', 'memory'), { name: 'memory', transport: 'stdio', command: 'npx', args: ['-y', 'old-pkg'] });
  assert.deepEqual(await readMcpServer(file, 'claude', 'last'), { name: 'last', transport: 'http', url: 'https://example.com/mcp' });
  assert.equal(await readMcpServer(file, 'claude', 'missing'), undefined);

  const backup = await editMcpServer(file, 'claude', 'memory', { name: 'mem', transport: 'stdio', command: 'npx', args: ['-y', 'new-pkg'] }, backups);
  assert.ok(backup && (await fs.readFile(backup, 'utf8')).includes('old-pkg'), 'the previous file is backed up');
  let config = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(config.other, true);
  assert.deepEqual(Object.keys(config.mcpServers), ['first', 'mem', 'last']);
  assert.deepEqual(config.mcpServers.mem, { type: 'stdio', command: 'npx', args: ['-y', 'new-pkg'], env: { TOKEN: 'secret' }, cwd: '/w' });

  // From a URL to a command: the URL goes, the headers stay.
  await editMcpServer(file, 'claude', 'last', { name: 'last', transport: 'http', url: 'https://new.example.com/mcp' }, backups);
  config = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(config.mcpServers.last, { type: 'http', url: 'https://new.example.com/mcp', headers: { Authorization: 'Bearer x' } });

  await assert.rejects(editMcpServer(file, 'claude', 'mem', { name: 'first', transport: 'stdio', command: 'x' }, backups), /already exists/);
  await assert.rejects(editMcpServer(file, 'claude', 'nope', { name: 'nope', transport: 'stdio', command: 'x' }, backups), /is not in/);
  await assert.rejects(editMcpServer(file, 'claude', 'mem', { name: 'mem', transport: 'http', url: 'http://evil.example.com' }, backups), /https/);
});

test('MCP JSON edit: Copilot CLI keeps its own tools list; VS Code uses "servers"', async () => {
  const dir = await tempDir();
  const backups = path.join(dir, 'backups');
  const cli = path.join(dir, 'mcp-config.json');
  await fs.writeFile(cli, JSON.stringify({ mcpServers: { gh: { type: 'local', command: 'gh-mcp', tools: ['search'] } } }));
  await editMcpServer(cli, 'copilot-cli', 'gh', { name: 'gh', transport: 'stdio', command: 'gh-mcp2', args: [] }, backups);
  assert.deepEqual(JSON.parse(await fs.readFile(cli, 'utf8')).mcpServers.gh, { type: 'local', command: 'gh-mcp2', tools: ['search'] });

  const vscodeFile = path.join(dir, 'vscode-mcp.json');
  await fs.writeFile(vscodeFile, JSON.stringify({ servers: { docs: { type: 'http', url: 'https://a.example.com' } } }));
  await editMcpServer(vscodeFile, 'vscode', 'docs', { name: 'docs', transport: 'stdio', command: 'docs-mcp', args: ['--port', '1'] }, backups);
  assert.deepEqual(JSON.parse(await fs.readFile(vscodeFile, 'utf8')).servers.docs, { type: 'stdio', command: 'docs-mcp', args: ['--port', '1'] });

  await fs.writeFile(vscodeFile, '{ // comment\n "servers": {} }');
  await assert.rejects(editMcpServer(vscodeFile, 'vscode', 'docs', { name: 'docs', transport: 'stdio', command: 'x' }, backups), /comments/);
});

test('MCP Codex TOML edit: replaces command/args/url, keeps enabled, other keys and .env; renames sub-tables', async () => {
  const dir = await tempDir();
  const backups = path.join(dir, 'backups');
  const file = path.join(dir, 'config.toml');
  const text = [
    'model = "gpt"',
    '',
    '[mcp_servers.docs]',
    'command = "npx"',
    "args = ['-y', \"old-pkg\"]",
    'enabled = false',
    'startup_timeout_sec = 20',
    '',
    '[mcp_servers.docs.env]',
    'TOKEN = "secret"',
    '',
    '[mcp_servers.other]',
    'url = "https://other.example.com"',
    '',
  ].join('\n');
  await fs.writeFile(file, text);

  assert.deepEqual(await readMcpServer(file, 'codex', 'docs'), { name: 'docs', transport: 'stdio', command: 'npx', args: ['-y', 'old-pkg'] });
  assert.deepEqual(await readMcpServer(file, 'codex', 'other'), { name: 'other', transport: 'http', url: 'https://other.example.com' });

  await editMcpServer(file, 'codex', 'docs', { name: 'documentation', transport: 'stdio', command: 'npx', args: ['-y', 'new pkg'] }, backups);
  assert.equal(
    await fs.readFile(file, 'utf8'),
    [
      'model = "gpt"',
      '',
      '[mcp_servers.documentation]',
      'command = "npx"',
      'args = ["-y", "new pkg"]',
      'enabled = false',
      'startup_timeout_sec = 20',
      '',
      '[mcp_servers.documentation.env]',
      'TOKEN = "secret"',
      '',
      '[mcp_servers.other]',
      'url = "https://other.example.com"',
      '',
    ].join('\n'),
  );

  await assert.rejects(editMcpServer(file, 'codex', 'documentation', { name: 'other', transport: 'stdio', command: 'x' }, backups), /already exists/);

  await fs.writeFile(file, '[mcp_servers.multi]\ncommand = "npx"\nargs = [\n  "-y",\n  "pkg",\n]\n');
  await assert.rejects(editMcpServer(file, 'codex', 'multi', { name: 'multi', transport: 'stdio', command: 'npx', args: [] }, backups), /several lines/);
  assert.match(await fs.readFile(file, 'utf8'), /"pkg"/, 'a refused edit leaves the file as it was');
});
