# AI Skills Manager

**See and control what your AI coding agents load — skills, rules, MCP servers, hooks and plugins — across Claude Code, Cursor, Codex and GitHub Copilot. Without running any of it.** Works in VS Code and compatible editors such as Cursor, and as a command line for CI.

The four agents read skills (`SKILL.md`), instructions, MCP servers and hooks from overlapping folders, and plugins or setup scripts add more behind your back. This extension shows the whole picture in one place:

- **which agent loads what**, and the duplicates and broken skills in between;
- **what changed** since you installed that plugin pack or agent harness, with undo;
- **what deserves a second look**: download-and-run hooks, unpinned `npx` servers, secrets written into commands;
- **what it costs**: a rough count of the tokens each agent spends on your setup before you type anything.

It never executes a skill, a hook, a script or an MCP server: it reads files. That makes it a good companion to agent harnesses and plugin packs (for example [ruflo](https://github.com/ruvnet/ruflo)): they run your agents, this shows what they installed.

![Overview: which agent loads which folder, duplicates and problems](docs/images/overview-dark.png)

## What it does

- **Multi-agent inventory:** scans the global and workspace folders that each agent reads according to its official documentation, plus any extra folders you configure.
  - **Monorepos:** also scans parent folders up to the repository root (Claude Code, Codex) and nested skills folders (Claude Code, Cursor).
  - Includes skills synced from claude.ai (`~/.claude/skills/synced`, read-only; only the signed-in account's), Claude Code **plugin** and **enterprise** skills (read-only, shown as `<plugin>:<skill>`), and Cursor's **category folders** (`skills/<group>/<skill>`).
- **Visibility matrix:** which agent loads which folder, and therefore each skill.
- **Map tab:** a skill × agent coverage table that says why an agent can't use a skill and copies it to the folder that closes the gap, plus an interactive agent → folder → skill diagram.
- **Knows your setup:** recognizes whether it runs in Cursor or VS Code and highlights that editor's agent. It also detects which of the four agents are installed (from files only: CLI on PATH, app, config file or editor extension; nothing is executed) and hides the ones it can't find, with a toggle to show all.
- **Diagnostics:**
  - duplicate names that one agent sees in two different folders;
  - frontmatter that breaks the [agentskills.io](https://agentskills.io/specification) spec (`name` ≠ folder name, missing `description`, length limits);
  - `skill.md` with the wrong casing;
  - broken symlinks;
  - folders without a `SKILL.md`.
- **Merge suggestions for duplicates:** when the same skill sits in several folders of the same scope, it suggests the smallest set of copies that still reaches every installed agent. *Merge* moves the redundant copies to the backup folder, *Use this version* makes differing copies identical, and *Compare* opens a file-by-file diff.
- **One-click fixes:** *Fix…* next to each fixable problem (or *Fix all*): set `name` to the folder name or rename the folder, add a missing `name`/`description`/frontmatter, rename `skill.md` to `SKILL.md`, remove a broken link. The exact change is shown first, SKILL.md edits are minimal one-line edits, and a backup is kept.
- **Skills catalog:** browse well-known collections (Anthropic, OpenAI, Awesome Copilot, Vercel, Microsoft, Hugging Face, NVIDIA, Superpowers) or search all of GitHub (sign-in required), see what you already have, and install through the same review flow.
- **Install from GitHub** (repository, folder, `…/blob/…/SKILL.md` or `owner/repo`):
  1. Analyzes the repository and rejects anything that isn't a skill, with a hint when it looks like a plugin or an MCP server.
  2. Lets you choose which skills to install.
  3. Downloads the **exact commit** to a staging area and reviews all of its content.
  4. Shows which agents will see the skill in the destination you pick.
  5. Asks for confirmation before writing anything.
- **Safe uninstall:** the folder is moved to a recoverable backup. If it's a symlink, only the link is removed.
- **Provenance:** records the repository, ref, commit and tree SHA of everything it installs. It also reads the provenance that `gh skill install` writes into `SKILL.md`.
- **Updates:** *Check for Updates* compares the installed tree SHA with the remote one (2 API calls per repository and branch). *Update…* first shows the added, modified and removed files, your local edits and the security review, then replaces the folder and keeps a backup.
- **On / off per agent:** Claude Code (`skillOverrides`: on, name only, only `/name`, off), Codex (`[[skills.config]] enabled = false`), and Cursor/Copilot (`disable-model-invocation` / `user-invocable` in the skill, with a warning that it edits the skill). Every change shows the exact file first and keeps a backup.
- **Config tab:** the instruction files (including nested `CLAUDE.md`/`AGENTS.md`), rules, subagents and Copilot custom agents, commands and prompt files, and MCP servers each agent loads (`CLAUDE.md`, `AGENTS.md`, `.cursor/rules`, `.github/instructions`, `.github/agents`, `.github/prompts`, `.mcp.json`, `~/.claude.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, Codex `config.toml`…). MCP environment variables and headers show names only; secret-looking arguments and connection-string passwords are masked.
  - **Create** a rule, subagent, command or prompt file from a per-agent template (never overwrites), or **delete** one to the backup folder.
  - **Add, edit, remove** (and, for Codex, **enable/disable**) MCP servers. Editing changes the name, command and arguments, or URL, and keeps the rest of the entry (`env`, `headers`, `enabled`…). Servers are written in each agent's documented format. Every change shows the exact file and entry first and keeps a backup. `~/.claude.json` is left to `claude mcp`, and JSON files with comments are left for you to edit by hand.
- **Add to project:** one click copies a global skill into the open project's skills folder that reaches the most installed agents.
- **Copy or move** between folders (global ↔ workspace, `.claude/skills` ↔ `.agents/skills`): before writing, shows which agents gain and lose the skill.
- **Remove duplicates:** fixes skills that one agent loads twice. See [Duplicates](#duplicates).
- **Team builder (Claude Code):** a **Team** tab to assemble your workflow visually (an architect, a principal developer, QA, reviewers…) and the `/team` skill that runs it. See [Team builder](#team-builder-claude-code).
- **Audit tab:** a security review of everything the agents load, a before/after snapshot with undo, a per-agent context estimate, an inventory of Claude Code plugins, and "one source of truth" for project skills. See [Audit](#audit).
- **Hooks:** the Config tab lists the hooks of all four agents (`.claude/settings.json`, subagent and skill frontmatter, `.cursor/hooks.json`, Codex `hooks.json` and `[hooks]` at every config level, `.github/hooks/*.json`…) with the command each one runs. Read-only.
- **Command line:** `ai-skills-manager check` runs the same review in a terminal or in CI, and fails a pull request that adds a risky hook or MCP server. See [Command line](#command-line).
- **Commands for each agent:** a **Commands** tab lists what you type to run a skill or a saved prompt in Claude Code, Cursor, Codex and Copilot. For Claude Code that covers your skills, `.claude/commands` files, enabled plugins and skills synced from claude.ai, and when two share a name it shows which one wins. See [Commands](#commands).
- Side bar, dashboard, light/dark/high-contrast themes, Workspace Trust.

![Skills tab: every skill, which agents load it, and its checks](docs/images/skills-dark.png)

## Duplicates

When the same skill sits in two folders that one agent reads (say `.claude/skills/lint` and `.agents/skills/lint`, both read by Cursor and Copilot), that agent sees it twice. **Remove all identical duplicates…** (Overview → *Merge suggestions*, or *AI Skills: Remove Duplicate Skills…*) fixes it without taking the skill away from any agent:

| Case | What happens |
|---|---|
| Identical copies, and the kept one reaches every agent the other did (e.g. project `.claude/skills/x` and your `~/.claude/skills/x`) | The extra copy is moved to the backup folder |
| Identical copies read by different agents (e.g. `.claude/skills` and `.agents/skills`: only Codex reads the second) | The extra copy is replaced with a relative link to the kept one: every agent keeps it, none sees it twice |
| Copies with different content | Not touched: compare them and keep one by hand |
| No safe fix (e.g. project `.agents/skills/x` vs `~/.claude/skills/x`: Codex doesn't read the global one) | Not touched; the dialog says which agent would lose it |

- "Identical" means the same files byte for byte, including the execute bit; `.DS_Store` is ignored. Skills folders that are links to each other are recognized as one folder, not as duplicates.
- A dialog lists every change before anything is written. Each copy is checked again right before it's changed, and one edited in the meantime is left alone.
- Removing a project copy in favour of your global one is flagged: if the project folder is committed, teammates lose it on their next pull.
- Read-only, synced (claude.ai), parent-folder and nested skills are never changed.

## Security model

- **Never executes** anything from a repository. Files are written **without execute permission**.
- Automatic (heuristic) review of every file:
  - invisible or bidirectional Unicode;
  - text that tries to override the agent's instructions;
  - `curl … | sh` and `base64 -d | sh`;
  - sending variables such as `*_TOKEN` elsewhere;
  - credential paths (`~/.ssh`, `~/.aws`);
  - binaries, scripts and hidden HTML comments.

  High-risk findings require a **second confirmation**. *Heuristics don't guarantee safety: only install from sources you trust.*
- Path-traversal protection (absolute paths, `..`, names that are invalid on Windows). Symlinks and submodules in the repository are skipped.
- Never overwrites without consent. Anything replaced goes to a backup, and a failure triggers an automatic rollback.
- The GitHub token (optional, from the editor's sign-in) lives only in memory, is sent only to `api.github.com` and `raw.githubusercontent.com`, and never reaches the webview.
- *Pin version…* in the Audit tab asks `registry.npmjs.org` or `pypi.org` for the latest version of that one package, only when you click it. Nothing else is sent, and nothing is installed.
- In **Restricted Mode**, workspace folders are read-only.
- The webview uses a strict CSP (no `unsafe-inline`), and all content is inserted as text.

## Usage

- **AI Skills** icon in the activity bar → tree by scope (Workspace / Global / Admin) → folder → skill. Click a skill to see its details; right-click for Open, Reveal, Copy Path, Copy or Move to…, Update… and Remove.
- Side bar buttons: **Open Dashboard**, **Install from GitHub…**, **Refresh**.
- Command palette: `AI Skills: …`

### Settings

| Setting | Purpose |
|---|---|
| `skillsManager.providers` | Agents to scan (remove the ones you don't use) |
| `skillsManager.extraLocations` | Extra folders, e.g. `{ "path": "~/.codeium/windsurf/skills", "readers": ["windsurf"] }` |
| `skillsManager.showEmptyLocations` | Show existing folders that contain no skills |
| `skillsManager.scanParentFolders` | Parent folders up to the repository root (default: on) |
| `skillsManager.scanNestedFolders` | Skills folders nested inside the workspace (default: on; max depth 6, skips `node_modules` and build folders) |
| `skillsManager.scanPlugins` | Skills of enabled Claude Code plugins (default: on) |
| `skillsManager.checkForUpdatesOnStartup` | Check for updates on startup, at most every 12 hours (default: off) |

## Team builder (Claude Code)

Run a request through your own team: each phase of the workflow (brief → design → develop → test → review) is done by the Claude Code subagent that plays that role, the roles hand work to each other through files, and the run stops for your approval at the gates.

| Piece | What it is | Where |
|---|---|---|
| Roles | Claude Code subagents: prompt, tools, model and color of each role | `.claude/agents/` or `~/.claude/agents/` |
| Your team | Which roles exist, which phase each one works in, which are switched off | `.claude/team.json` (project) or `~/.claude/team.json` (all projects) |
| The workflow | The `/team` skill: runs the phases, delegates, stops at the gates | `.claude/skills/team/` or `~/.claude/skills/team/` |

**Team tab** (*AI Skills: Open Team Builder*, or the organization icon in the side bar):

- one column per phase and one card per role: switch roles on and off, change the agent, model and skills of a role, move it to another phase, add roles and custom phases, mark the phases that stop for approval;
- **Save team…** writes `team.json` after a confirmation, keeping the previous file as a backup;
- **Setup**: installs the `/team` skill and the six bundled agents (architect, principal-dev, qa-engineer, code-reviewer, security-reviewer, ux-designer). It never replaces an agent file you already have;
- shows whether Claude Code agent teams are enabled for **live mode**, and copies the settings snippet. It never edits Claude Code's settings files.

In Claude Code:

```text
/team show                      see the team
/team add coupon codes to cart  run the workflow
/team --live <request>          run it as an agent team (experimental)
```

- **Subagents mode** (default): each role is a subagent that reports back to the lead.
- **Agent-team mode** (`"mode": "agent-team"` or `--live`): each role is a teammate you can watch and talk to. It needs `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, costs more tokens, and Claude Code's docs recommend subagents for sequential work.

![Team tab: one column per phase, one card per role](docs/images/team-dark.png)

The `team.json` format is documented in [templates/team/skill/team-format.md](templates/team/skill/team-format.md).

## Commands

The **Commands** tab (*AI Skills: Open Slash Commands*) has one view per agent: Claude Code, Cursor, Codex and GitHub Copilot.

### Claude Code

The Claude Code view lists what you can type after `/` in Claude Code in this workspace. It applies the naming rules from [Claude Code's skills docs](https://code.claude.com/docs/en/skills):

| Source | You type | Read from |
|---|---|---|
| Your skills | `/name`. A personal skill wins over a project one with the same name | `~/.claude/skills`, `.claude/skills` (plus parent and nested folders) |
| Command files | `/name`, or `/folder:name` in a sub-folder. A skill with the same name wins | `.claude/commands`, and `~/.claude/commands` ❓ (not in the current docs) |
| Enabled plugins | `/plugin:name` | `~/.claude/plugins/installed_plugins.json`, `enabledPlugins` in your settings files, each plugin's `plugin.json` |
| Synced from claude.ai | `/anthropic-skills:name`, and `/name` while no other command uses it | `~/.claude/skills/synced` |

- **Each command** shows its description and argument hint. It's marked when only you can run it (`disable-model-invocation`), and when another command takes its name. **Copy** puts the command on the clipboard; **Open** opens its file.
- **Cards** show:
  - the installed plugins, whether each one is on, and which settings file decides;
  - skills only Claude uses (`user-invocable: false`);
  - skills other agents load but Claude Code doesn't.
- **Not listed:**
  - built-in commands and bundled skills (`/help`, `/compact`…), see [Claude Code's commands](https://code.claude.com/docs/en/commands);
  - MCP prompts;
  - anything enabled only through managed settings.

![Commands tab: everything you can type after / in Claude Code](docs/images/commands-dark.png)

### Cursor, Codex and Copilot

Docs checked on 3 Dec 2026. None of the three says which entry runs when two share a name, so the tab marks the clash (*same name*) instead of choosing one.

| Agent | Skills | Saved prompts | Read from |
|---|---|---|---|
| Cursor | `/name` | Command files, `/name` (the older format; `/migrate-to-skills` converts them) | `.cursor/commands`, `~/.cursor/commands` ⚠️. Cursor's current docs no longer describe these folders |
| Codex | `$name` (or pick one with `/skills`) | Custom prompts, `/prompts:name` (deprecated in favour of skills) | `$CODEX_HOME/prompts` (default `~/.codex/prompts`), top level only |
| Copilot (VS Code) | `/name`. Skills with `user-invocable: false` are listed apart, because they aren't slash commands | Prompt files, `/name` (the `name` field, or the file name). They run only in Local sessions | `.github/prompts`, and the VS Code profile's `prompts` folder ⚠️ |

The skills are the ones each agent loads, as the Skills tabs show them.

## Map

![Map tab: skill × agent coverage and the agent → folder → skill diagram](docs/images/map-dark.png)

## Audit

`AI Skills: Open Audit`, or the **Audit** tab. Everything here is read from files; nothing runs.

![Audit tab: security review, what a plugin pack added since the snapshot, context per agent, plugins](docs/images/audit-dark.png)

- **Security review** across MCP servers, hooks, skills and Claude Code plugins:
  - **high:** a command that downloads a script and runs it (`curl … | sh`, `irm … | iex`); a secret written into a command or URL (masked in the dashboard); a SKILL.md with hidden characters, text that tries to override the agent, or an instruction to hide what the agent does from you;
  - **check:** `npx`, `uvx`, `pnpm dlx` packages without a pinned version, which run whatever is newest each time; plain `http://` to another machine;
  - **info:** scripts inside skills that the agent may run; programs a plugin adds to the PATH of Claude Code's Bash tool; HTML comments; asking the agent to keep a detail (an id, a link) from you.

  A summary at the top says whether anything needs you. Findings are grouped by where they come from:
  - **Your setup:** your config files and skills (including skills you copied from others).
  - **Plugins you installed.**
  - **Built into your agents, synced from claude.ai or set by your organization** (folded). You can't edit these files, so they stay at info unless the problem is serious: hidden characters, sending secrets out, running decoded code, deleting your home folder. Each one says what its level would be in your own files.

  Each finding says **what to do**, with a button when there is one:
  - **Open at the line:** opens the file as text at the exact entry.
  - **Show scripts:** pick a skill's script and read it as text.
  - **Pin version…:** suggests the latest version from npm or PyPI (only the package name is sent), then shows the before/after of the MCP entry and saves with a backup.
  - **Copy disable command:** copies `claude plugin disable <plugin>` for a plugin's finding.

  **Mark as reviewed** hides a finding until its file, command or scripts change; then it comes back. *Show again* undoes it. **Copy as Markdown** puts the review on the clipboard for an issue or a pull request (project paths are relative, home paths start with `~`). These are heuristics: a finding means "look at this", not "this is malware".
- **Before / after:** *Take snapshot* before you install a plugin, a harness or a setup script. Afterwards the tab lists every skill, subagent, command, rule, instruction file, MCP server, hook and plugin that was added, removed or changed. Added skills, rules, subagents, commands and MCP entries have an undo button that goes through the usual confirmation and keeps a backup.
- **Loaded before you type:** for each agent, the skill list (names and descriptions) plus the instruction files and rules that load at launch, as characters / 4 ≈ tokens, next to each agent's documented limits (Claude Code: skill list up to 1% of the context window; Codex: up to 2%, and `AGENTS.md` up to 32 KiB). Skills with `disable-model-invocation` are left out where the agent documents it. MCP tool definitions aren't counted: that would mean starting the servers.
- **Claude Code plugins:** each plugin's skills, commands, subagents, hooks, MCP servers and `bin/` programs in one card, and MCP server names that are also in your own config.
- **One source of truth for project skills:** moves the skills in `.claude/skills`, `.cursor/skills`, `.github/skills` and `.codex/skills` to `.agents/skills` (read by Cursor, Codex and Copilot) and leaves a relative link in `.claude/skills` for Claude Code. Agents that read both folders see one skill. Name clashes are left for you to merge first; links aren't created on Windows. A skill git tracks isn't moved if git ignores `.agents/skills` (it says which file and line), so a clone never ends up with a link and no skill.

## Command line

The extension ships the same review as a command (`dist/cli.js`, Node 18 or later):

```text
ai-skills-manager check [folder] [--project-only] [--fail-on high|warning|info|none] [--baseline file] [--json]
ai-skills-manager snapshot [folder] [--project-only] [--out file]
ai-skills-manager accept [folder] [--project-only] --reviewed file
```

- `check` prints the review as Markdown and exits with 1 when a finding reaches `--fail-on` (default `high`).
- `--project-only` reads only the project's files: no `~/.claude`, `~/.cursor` or plugins. Use it in CI.
- `accept --reviewed .github/ai-agents-reviewed.json` marks every current finding as reviewed in that file (read them first). `check --reviewed .github/ai-agents-reviewed.json` then hides them, counts them in the summary, and shows them again when their file, command or scripts change. The file uses paths relative to the project, so you can commit it.
- `snapshot --out .github/ai-agents.json` saves what the agents load, with paths relative to the project. `check --baseline .github/ai-agents.json` then lists what was added, removed or changed, and exits with 1 if anything was.

Run it from the installed extension (`node ~/.vscode/extensions/sefas-labs.ai-skills-manager-<version>/dist/cli.js check`, or `~/.cursor/extensions/…` in Cursor), or from a checkout (`npm ci && npm run build && node dist/cli.js check`). In GitHub Actions, pin the version you trust:

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 22
- name: Review what AI agents load
  run: |
    git clone --depth 1 --branch v0.5.0 https://github.com/sefas-labs/ai-skills-manager "$RUNNER_TEMP/asm"
    (cd "$RUNNER_TEMP/asm" && npm ci --ignore-scripts && npm run build)
    node "$RUNNER_TEMP/asm/dist/cli.js" check --project-only --baseline .github/ai-agents.json >> "$GITHUB_STEP_SUMMARY"
```

## Contributing

Building, testing and publishing are described in [CONTRIBUTING.md](CONTRIBUTING.md). Bugs and ideas: [GitHub issues](https://github.com/sefas-labs/ai-skills-manager/issues).

## Known limitations

- MCP: editing covers the name, command and arguments, or URL; `env` and `headers` values are edited by hand (their values never reach the dashboard). `~/.claude.json` (use `claude mcp`), JSON files with comments and TOML values spread over several lines are not edited. Enable/disable only for Codex; the other agents do it in their own UI. The extension never starts an MCP server, so it doesn't check whether one works.
- Not covered: Cursor user rules (kept in its settings), skills contributed by VS Code extensions. Cursor's built-in skills folder and the layout of claude.ai synced plugins were observed on disk, not documented.
- The Commands tab:
  - Claude Code: plugin commands don't come from managed settings or `--plugin-dir` (the skill inventory does read managed settings). Sub-folders of a plugin's `commands/` are not walked, because the docs don't say how they are named;
  - Cursor, Codex and Copilot: command and prompt folders are read at their top level only. Cursor's command folders and Copilot's profile prompt folder are observed, not documented (⚠️). Copilot CLI's own commands are not listed.
- Audit: the review is heuristic and reads files only. A plugin's `plugin.json` paths are read only when they start with `./` and stay inside the plugin; MCP bundles (`.mcpb`) and URLs are pointed out, not read. Undo after a snapshot covers skills, rules, subagents, commands and MCP entries; hooks, instruction files and plugins are opened for you to change. The context estimate is characters / 4, not the agent's tokenizer. One source of truth reads git's ignore files itself (it never runs git); an `excludesFile` set in a repository's own config isn't read. Findings you mark as reviewed in the editor are kept per user, in the extension's storage; the command line uses its own file (`--reviewed`).
- Command line: not on npm, because the `ai-skills-manager` name there belongs to an unrelated project. Run it from the extension or a checkout, as shown above.
- GitHub only (no GitLab or Bitbucket). In huge repositories the file tree may come back truncated.
- Every dialog flow is tested end to end with the bundled extension and a simulated editor, not yet by hand in every editor and theme. If something looks wrong, please [open an issue](https://github.com/sefas-labs/ai-skills-manager/issues).
- The proxy was verified with `http.proxy` in VS Code 1.140 and Cursor 3.25.9 (based on VS Code 1.128). In older VS Code versions, `fetch` may not honor it.
- Team builder: the `/team` run itself is Claude following the skill's instructions; the extension can't test it. The Team tab uses the first workspace folder, doesn't list plugin agents (type `plugin:agent` by hand), and doesn't see `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` when it's set in a shell or in managed settings.

## License

[MIT](LICENSE). The dashboard bundles [Codicons](https://github.com/microsoft/vscode-codicons) (icon font © Microsoft, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
