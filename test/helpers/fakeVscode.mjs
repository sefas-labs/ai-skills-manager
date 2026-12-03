// A fake `vscode` module, enough to activate dist/extension.js in plain Node.
// Used by the smoke test and by scripts/screenshots.mjs.
import * as path from 'node:path';

export function makeFakeVscode(state) {
  class EventEmitter {
    constructor() { this.listeners = []; this.event = (fn) => { this.listeners.push(fn); return { dispose() {} }; }; }
    fire(v) { for (const l of this.listeners) l(v); }
    dispose() {}
  }
  const noopEvent = () => ({ dispose() {} });
  class Uri {
    constructor(p) { this.fsPath = p; this.scheme = 'file'; this.path = p; }
    static file(p) { return new Uri(p); }
    static parse(s) { return new Uri(s); }
    static joinPath(base, ...segs) { return new Uri(path.join(base.fsPath, ...segs)); }
    toString() { return 'file://' + this.fsPath; }
  }
  class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state; } }
  class MarkdownString { constructor() { this.value = ''; } appendMarkdown(s) { this.value += s; return this; } appendText(s) { this.value += s; return this; } }
  const panelMessages = [];
  let receive;
  return {
    EventEmitter, Uri, TreeItem, MarkdownString,
    RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
    Position: class { constructor(line, character) { this.line = line; this.character = character; } },
    Range: class { constructor(start, end) { this.start = start; this.end = end; } },
    ThemeIcon: class { constructor(id) { this.id = id; } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ViewColumn: { Active: -1 },
    ProgressLocation: { Notification: 15 },
    workspace: {
      workspaceFolders: [{ uri: Uri.file(state.workspace), name: 'project', index: 0 }],
      isTrusted: true,
      onDidChangeWorkspaceFolders: noopEvent,
      onDidGrantWorkspaceTrust: noopEvent,
      onDidChangeConfiguration: noopEvent,
      getConfiguration: () => ({ get: (_k, d) => d }),
      createFileSystemWatcher: () => ({ onDidCreate: noopEvent, onDidChange: noopEvent, onDidDelete: noopEvent, dispose() {} }),
      fs: { createDirectory: async () => {} },
    },
    window: {
      onDidChangeWindowState: noopEvent,
      createTreeView: (id, opts) => { state.tree = opts.treeDataProvider; state.view = { id, dispose() {} }; return state.view; },
      showInputBox: async () => undefined,
      showTextDocument: async (uri, options) => { state.opened.push(uri.fsPath); state.openedAt = options?.selection?.start?.line; },
      showInformationMessage: async (...a) => { state.messages.push(a[0]); return undefined; },
      showWarningMessage: async (...a) => { state.messages.push(a[0]); return undefined; },
      showErrorMessage: async (...a) => { state.messages.push(a[0]); return undefined; },
      setStatusBarMessage: () => ({ dispose() {} }),
      createOutputChannel: () => ({ info() {}, warn() {}, error() {}, debug() {}, trace() {}, appendLine() {}, show() {}, dispose() {} }),
      createWebviewPanel: () => {
        const panel = {
          webview: {
            html: '', cspSource: 'vscode-resource:',
            asWebviewUri: (u) => u,
            postMessage: async (m) => { panelMessages.push(m); return true; },
            onDidReceiveMessage: (fn) => { receive = fn; return { dispose() {} }; },
          },
          reveal() {}, onDidDispose: noopEvent, dispose() {},
        };
        state.panel = panel;
        state.panelMessages = panelMessages;
        state.send = (m) => receive(m);
        return panel;
      },
    },
    commands: {
      registerCommand: (id, fn) => { state.commands.set(id, fn); return { dispose() {} }; },
      executeCommand: async (id, ...args) => { state.executed.push([id, ...args]); },
    },
    env: { appName: 'Cursor', clipboard: { writeText: async (t) => { state.clipboard = t; } }, openExternal: async () => true },
    extensions: { all: [{ id: 'Anthropic.claude-code' }] },
    authentication: { getSession: async () => undefined },
  };
}
