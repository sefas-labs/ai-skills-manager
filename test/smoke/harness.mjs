// Shared harness for the smoke tests: a fake `vscode` module, a temp HOME and
// a loader for the real bundled extension (dist/extension.js).
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Module from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const require = createRequire(import.meta.url);
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export { makeFakeVscode } from '../helpers/fakeVscode.mjs';

export function setupFs() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skills-smoke-')));
  const home = path.join(tmp, 'home');
  const workspace = path.join(tmp, 'project');
  const mk = (dir, name, desc = 'A test skill. Use in tests.') => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nBody of ${name}.\n`);
  };
  mk(path.join(home, '.claude/skills'), 'global-one');
  mk(path.join(home, '.agents/skills'), 'global-one', 'A different copy.');
  mk(path.join(workspace, '.agents/skills'), 'project-skill');
  fs.mkdirSync(path.join(workspace, '.agents/skills/project-skill/scripts'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.agents/skills/project-skill/scripts/run.sh'), 'echo hi\n');
  return { tmp, home, workspace };
}


/**
 * Activates a fresh copy of dist/extension.js against `fake`. Modals answer
 * with their first action (override fake.window.* to change that).
 */
export async function loadExtension(fake, tmp) {
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return fake;
    return origLoad.call(this, request, ...rest);
  };
  delete require.cache[require.resolve(path.join(root, 'dist/extension.js'))];
  const ext = require(path.join(root, 'dist/extension.js'));
  const memento = new Map();
  const api = await ext.activate({ subscriptions: [], extensionUri: fake.Uri.file(root), globalStorageUri: fake.Uri.file(path.join(tmp, 'storage')), globalState: { get: (k) => memento.get(k), update: async (k, v) => memento.set(k, v) } });
  return { api, restore: () => (Module._load = origLoad) };
}
