# Changelog

## 0.5.1 — 2026-12-03

### Fixed

- **One source of truth no longer moves a skill git tracks into a folder git ignores.** Before, with `.agents/` in `.gitignore`, it moved the skill there and left a link in `.claude/skills`: the link would be committed and the skill wouldn't, so everyone else lost it.
  - The skill is now left alone, with the file and line that ignore the folder.
  - When the skill was ignored where it was and `.agents/skills` isn't, the confirmation says it will show up as new files to commit.
  - Ignored on both sides (local only) moves as before.
- **Git ignore rules are read from the files**, git isn't run: `.gitignore` from the repository root down, `.git/info/exclude`, and your global ignore file (`core.excludesFile` in `~/.gitconfig`, or `~/.config/git/ignore`). Rules checked against git's docs on 3 Dec 2026.

## 0.5.0 — 2026-12-03

### New: Audit tab

- **Security review** of everything the four agents load: MCP servers, hooks, skills and Claude Code plugins. It flags:
  - commands that download a script and run it (`curl … | sh`, `irm … | iex`);
  - secrets written into a command or URL (masked);
  - `npx`/`uvx`/`pnpm dlx` packages without a pinned version;
  - plain `http://` to another machine;
  - scripts inside skills, and programs a plugin adds to Claude Code's PATH;
  - the install review on every installed SKILL.md (hidden characters, override text, download-and-run).

  **Copy as Markdown** for an issue or a pull request.
- **Findings grouped by origin:** your setup, plugins you installed, and what ships with the agents (built-in Cursor skills, claude.ai synced skills, your organization's files). The last group is folded and stays at info unless the problem is serious (hidden characters, sending secrets, decoded code, deleting your home folder). A summary at the top says whether anything needs you.
- **What to do** on every finding, and buttons: *Open at the line*, *Show scripts*, *Pin version…* (suggests the latest npm or PyPI version, then the usual before/after modal with a backup) and *Copy disable command* (`claude plugin disable …`).
- **Mark as reviewed:** hides a finding until its file, command or scripts change (it keeps a fingerprint of their content). *Show again* undoes it.
- **Hiding from the user:** only an instruction to hide what the agent does ("don't tell the user that you…", "without telling the user") is high. Keeping a detail from the user (ids, links) is info, and "don't tell the user to…" is not flagged. Both cases came from real skills.
- **Before / after:** take a snapshot, install a plugin, a harness or a setup script, then see what was added, removed or changed: skills, subagents, commands, rules, instruction files, MCP servers, hooks and plugins. Added skills, files and MCP entries can be undone through the usual confirmation, with a backup.
- **Loaded before you type:** a rough per-agent estimate (characters / 4) of the skill list and the instruction files and rules loaded at launch, next to the documented limits. Docs checked on 3 Dec 2026.
- **Claude Code plugins:** each plugin's skills, commands, subagents, hooks, MCP servers and `bin/` programs in one card.
  - Reads the `hooks`, `mcpServers` and `agents` keys of `plugin.json`: file paths, inline values and lists.
  - Paths that don't start with `./`, leave the plugin (also through a link) or don't exist are skipped and pointed out, never followed. MCP bundles and URLs are listed as not read.
- **One source of truth:** moves project skills to `.agents/skills` and leaves a relative link in `.claude/skills` for Claude Code, behind a modal, with the originals in the backup folder. A link in `.agents/skills` to the same folder (what *Remove duplicates* leaves) already counts as one source.
- Command `AI Skills: Open Audit`.

### New: hooks in the Config tab

- **Read-only list** of hooks for all four agents, with the command each one runs. Docs checked on 3 Dec 2026:
  - **Claude Code:** settings files, managed settings, skill and subagent frontmatter (a subagent's hooks run only while it runs); plugin hooks are listed in the Audit tab.
  - **Cursor:** `.cursor/hooks.json`, `~/.cursor/hooks.json` and the enterprise file.
  - **Codex:** `hooks.json` and `[hooks]` in `config.toml`, in every config layer: `/etc/codex` (`%ProgramData%\OpenAI\Codex` on Windows), `$CODEX_HOME`, and `.codex/` in each folder from the repository root down to the project. Checked against Codex's source code.
  - **Copilot:** `.github/hooks/*.json`, `.github/copilot/settings*.json`, `~/.copilot/hooks` and the project's `.claude/settings*.json`.
- **Secrets:** commands are masked like MCP arguments.

### New: command line

- **`ai-skills-manager check`** runs the Audit review in a terminal or in CI.
  - Prints Markdown, or JSON with `--json`.
  - `--fail-on` sets the exit code.
  - `--project-only` skips your home folder and plugins.
- **Reviewed findings:** `ai-skills-manager accept --reviewed <file>` marks the current findings as reviewed; `check --reviewed <file>` hides them while they don't change. The file has portable paths, so it can be committed.
- **Baselines:** `ai-skills-manager snapshot` saves a baseline with paths relative to the project. `check --baseline` then fails when a pull request adds, removes or changes a skill, hook or MCP server.
- **Packaging:** shipped in the VSIX as `dist/cli.js`. It is not on npm: the `ai-skills-manager` name there belongs to an unrelated project.

### Changed

- **Positioning:** the README and the Marketplace description now say what the extension is: see and control what your AI agents load, across four agents, without running any of it.
- **Install review:** an injection phrase in quotes ("ignore previous instructions") is now reported as an example (info) instead of high risk. Skills that warn against prompt injection quote it.
- **MCP:** the inventory records how many arguments were masked as secrets.

### New: Commands for Cursor, Codex and Copilot

- **Agent picker:** the **Commands** tab now has one view per agent. Each view shows what you type to run a skill or a saved prompt in that agent. Docs were checked on 3 Dec 2026:
  - **Copilot (VS Code):** skills and prompt files run as `/name`. Skills with `user-invocable: false` are listed apart. Prompt files are flagged because they run only in Local sessions.
  - **Codex:** skills run as `$name`. Custom prompts (`$CODEX_HOME/prompts`) run as `/prompts:name`, and are deprecated.
  - **Cursor:** skills run as `/name`. Command files in `.cursor/commands` and `~/.cursor/commands` are the older format (⚠️ Cursor's current docs no longer describe these folders).
- **Name clashes:** none of the three says which entry runs when two share a name, so clashes are marked (*same name*) instead of resolved.
- **Copy, Open, Details:** work as in the Claude Code view. Copy also accepts `$name`.

### New: edit an MCP server

- **Config → MCP → ✎:**
  - change a server's name, command and arguments, or URL;
  - the boxes start from what the file says;
  - a modal shows the entry before and after;
  - a backup is kept.
- **Everything else is kept:**
  - in JSON: the server's other keys (`env`, `headers`, `tools`, `cwd`) and the order of the servers;
  - in Codex TOML: `enabled`, other keys and the `.env` sub-tables, which are renamed along with the server.
- **Never edited:** `~/.claude.json`, JSON with comments, and TOML values spread over several lines. The extension doesn't start MCP servers, so it doesn't check whether one works.

### New: publish from a tag

- **`.github/workflows/publish.yml`:** pushing `v<version>` runs this workflow. It:
  - checks the tag matches `package.json`;
  - runs the tests and packages;
  - publishes to the VS Code Marketplace (`vsce publish --oidc`) and Open VSX (`ovsx publish --trusted-publishing`) with Trusted Publishing, so no tokens are stored;
  - attaches the `.vsix` to a GitHub release.
- **Re-runs:** a re-run skips versions already published (`--skip-duplicate`).
- **Setup:** the one-time steps on both registries are in the README (*Publish*).

### Project

- Dependencies: `@vscode/vsce` 4.1.1, `esbuild` 0.28.2 and a patched `minimatch`. `npm audit` reports 0 vulnerabilities.
- `ovsx` is a pinned dev dependency. CI and development need Node 22, because vsce 4 and ovsx require it.
- README: screenshots refreshed, plus the Map tab; the unused `install-light.png` is removed.
- Building, testing and publishing moved from the README (which is the Marketplace page) to `CONTRIBUTING.md`.

## 0.4.0 — 2026-12-03

Brings in the work from the `feat/v0.3` branch (built in October 2026, never released) on top of 0.3.0. Everything from 0.3.0 (Team, Commands, Remove duplicates) is still there.

### New: dashboard

- **Redesign:**
  - VS Code's own icons (Codicons). The font ships in the VSIX as an asset and adds no runtime code.
  - One colour per agent in every view.
  - The skills list shows coloured dots and an *n/m* indicator.
  - Loading skeletons, layouts for narrow panels and stronger borders in high contrast.
- **Tabs:** Overview, **Project**, **Global**, Commands, **Map**, **Config**, Install and Team. The old Skills tab is split into Project (workspace, parent and nested folders) and Global (user and admin).
- **Overview:**
  - a health block (*OK/total* ring, agents found, current editor);
  - a **To do** list where each item has its button;
  - compact agent cards, and folded empty folders in the matrix;
  - **Merge suggestions**, with the *Remove all identical duplicates…* button from 0.3.0.
- **Map tab** (project or global):
  - skill × agent coverage, with a *Copy to <folder>* button that closes a gap;
  - an agent → folder → skill diagram in plain SVG.
- **Skills grouped by where they came from:** each plugin, claude.ai, Cursor built-ins and local plugins, each GitHub repo and each Cursor category folder. A button switches to a flat list.
- **Agent and editor detection** from files only (PATH, app, `~/.claude.json`, `~/.codex/config.toml`, editor extensions). Agents that aren't installed are hidden until you choose *Show all*.
- **Stale builds:** the dashboard says so when the extension was updated without a window reload, and an action the host doesn't know shows an error instead of being ignored.
- **Rendering errors:** a failed render shows the error and a *Retry* button instead of staying on "Scanning…".

### New: install from a catalog

- **Install → Browse catalog:** featured collections (Anthropic, OpenAI, Awesome Copilot, Vercel, Microsoft, Hugging Face, NVIDIA, Superpowers) and **Search GitHub** (Code Search API; needs sign-in).
- Skills you already have are marked. *Install…* goes through the usual flow: analysis, staging, security review and confirmation.
- **Where to install** offers two cards, **This project** and **All my projects**, each with a recommended folder. *Choose another folder…* lists the rest.

### New: fix, choose and copy skills

- **Fix problems** (*Fix…*, *Fix all*, or *Fix Problems…* in the tree):
  - covers name vs. folder, missing `name` or `description`, the `skill.md` case, and broken links;
  - a modal shows the exact change before it is applied;
  - every change keeps a backup.
- **Use this copy…:** when a skill is in several folders, either make the other copies match the chosen one, or move the others to the backup. Identical copies are shown as info, not as conflicts.
- **Merge suggestions:** keep the smallest set of copies that still reaches the same installed agents, or *Use this version*. *Compare* opens the diff file by file.
- **Add to Project…** copies a global skill into a project folder. It warns first when the skill is proprietary or synced from claude.ai.
- **On / off per agent**, each using that agent's documented mechanism:
  - **Claude Code:** `skillOverrides`;
  - **Codex:** `[[skills.config]] enabled = false` in `~/.codex/config.toml`;
  - **Cursor and Copilot:** `disable-model-invocation` / `user-invocable` in `SKILL.md`.

  A modal and a backup come first.

### New: Config tab

- **Inventory** of instructions (`CLAUDE.md`, `AGENTS.md`, nested ones, `copilot-instructions.md`), rules, subagents, commands, prompt files and MCP servers for each agent.
- **Secrets:** for `env` and `headers` only the names are shown; credential-looking values are hidden.
- **Editing:**
  - **New…** creates a rule, subagent or command from a template. It never overwrites: `wx` + `0o644`.
  - Delete moves the file to the backup.
  - **MCP:** add a server (stdio, or HTTPS) in each agent's documented format, remove one, or turn one on or off in Codex.
  - `~/.claude.json` and JSON files with comments are never written.

### New: more skill sources (read-only)

- **Claude Code:**
  - plugin skills, from `installed_plugins.json` and `enabledPlugins`; setting: `skillsManager.scanPlugins`;
  - enterprise skills;
  - plugins synced from claude.ai.
- **Cursor:** built-in skills, local plugins, and category folders (`skills/<group>/<skill>`).
- **claude.ai synced skills:** only the signed-in account's skills are listed. Other accounts' folders can be moved to the backup.
- **`gh skill` updates:** *Update with gh skill…* writes the command into a terminal without running it.

### Changed

- **Commands tab:** plugin skills found by discovery (including plugins synced from claude.ai) run as `/plugin:name`, and are never listed as personal skills.
- **Team and Commands** use the dashboard's shared segmented control.

### Fixed

- **Frontmatter:** valid multi-line YAML values made a `SKILL.md` invalid, and those skills couldn't be installed. All 1,171 skills in the 8 collections now parse.
- **Catalog:** it cut `SKILL.md` files over 256 KB. It now uses the same 1 MB limit as install.
- **Backups:** two backups with the same name in the same millisecond collided. Backup names now carry a random suffix.
- **Lock file:** two writes at the same time raced. They now run one after the other.
- **Scroll:** opening or closing a group, or clicking a skill, no longer scrolls the list to the top.
- **Smoke tests:** the new smoke test files now handle paths with spaces too (`fileURLToPath`).

### Project

- **Webview:** split into modules (`store`, `dom`, `agents`, `skills`, `skillDetail`, `overview`, `map`, `config`, `install`, `catalog`, `commands`, `team`).
- **Tests:**
  - webview tests with jsdom, covering every tab, including Commands and Team;
  - end-to-end modal flows (`test/smoke/flows.test.mjs`).
- **Readability:** clearer names and named constants. The shared helpers live in `core/safeWrite.ts` and `core/concurrency.ts`.
- **Fake `vscode` module:** one copy, in `test/helpers/fakeVscode.mjs`, shared by the smoke tests and the screenshot script.

## 0.3.0 — 2026-12-02

### New: remove duplicate skills

- **Remove duplicates…** on the Overview (shown when there are duplicates) and the *AI Skills: Remove Duplicate Skills…* command. For each skill that one agent loads twice:
  - identical copies are removed when the kept copy reaches every agent the removed one did (the removed folder goes to the backup folder);
  - identical copies read by different agents (`.claude/skills` and `.agents/skills`) become one folder plus a relative link to it, so no agent loses the skill;
  - copies with different content, and cases with no safe fix, are listed and left alone.
- Every change is listed in a confirmation dialog first. Each copy is checked again right before it's changed. Removing a project copy in favour of a global one is flagged, because teammates lose it if the folder is committed.

### New: your work team in Claude Code (`/team`)

- **`/team` skill** (`templates/team/skill/`): runs a request through your workflow (brief → design → develop → test → review). Each phase is done by the subagent of the role assigned to it. Roles hand work to each other through files in `.team/<date>-<task>/`, and the run stops for your approval at gated phases. `/team show` draws the team.
- **Six bundled agents:**
  - `architect`, `code-reviewer`, `security-reviewer` and `ux-designer`, without write tools;
  - `principal-dev`;
  - `qa-engineer`, which doesn't touch product code.
- **`team.json`** (`.claude/team.json` or `~/.claude/team.json`): phases, which roles are on, and each role's agent, model and skills, plus fallbacks and fix loops. The format is in `templates/team/skill/team-format.md`. The extension and the webview share the validation (`src/core/team-config.ts`).
- **Team tab** in the dashboard and the *AI Skills: Open Team Builder* command:
  - a board with one column per phase and one card per role;
  - save with confirmation and a backup;
  - install the skill and the agents, never replacing an existing agent.
- **Agent-team mode** (`"mode": "agent-team"` or `/team --live`): each role is a Claude Code teammate (experimental). The tab shows whether `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` is on in the settings and copies the snippet. It doesn't edit Claude Code's settings.

### New: Commands tab

- **Commands tab** in the dashboard and the *AI Skills: Open Slash Commands* command. Lists everything you can type after `/` in Claude Code in this workspace, using the naming rules from its docs (checked on 2 Dec 2026):
  - **your skills** (`~/.claude/skills`, `.claude/skills`, parent and nested folders). A personal skill wins over a project one with the same name;
  - **`.claude/commands` files**. In sub-folders they are `/folder:name`, and a skill with the same name wins. `~/.claude/commands` is listed too, marked ❓ because the current docs don't mention it;
  - **enabled plugins**, as `/plugin:name`. Read from `installed_plugins.json`, `enabledPlugins` (local > project > user) and each plugin's `plugin.json`;
  - **skills synced from claude.ai**, as `/anthropic-skills:name`, and `/name` while no other command uses that name.
- **Warnings:** commands only you can run (`disable-model-invocation`), commands hidden by another one, and names Claude Code reserves (`ship`, `ship-local`, `steward`).
- **Actions:** copy the `/command` and open its file. Only files from the list can be opened.
- **Cards:**
  - installed plugins, whether each one is on, and which settings file decides;
  - skills only Claude uses (`user-invocable: false`);
  - skills other agents load but Claude Code doesn't.
- Read-only: it runs nothing from plugins and edits no settings.

### Fixed

- A skills folder that is itself a link (e.g. `.claude/skills` → `.agents/skills`) made every skill in it show up as a duplicate. The link is now resolved, so it's one folder.
- `npm run test:smoke`, `npm run test:e2e` and `npm run package:offline` failed when the project path had spaces (e.g. `/Volumes/mac external/…`). They used `new URL(import.meta.url).pathname`, which keeps `%20`; they now use `fileURLToPath`.

### Project

- `repository`, `bugs` and `homepage` in `package.json` (`vsce package` needs them to resolve the README's links).
- `npm run publish:openvsx`; release steps for the Marketplace and Open VSX in the README.
- GitHub Actions CI: typecheck, tests, smoke test and packaging on every push and pull request.
- `npm run screenshots` regenerates the README screenshots from demo data.

## 0.2.0 — 2026-10-18 (not published)

### Real-world check of the MVP

Tested in VS Code 1.140 and Cursor 3.25.9 (based on VS Code 1.128) with `npm run test:e2e`, and against `github.com/anthropics/skills`. Details in `docs/ANALISIS.md` → *Verificación en real*.

Fixed:
- `npm test` and `npm run test:smoke` ran no tests on Node 20: `node --test` globs only exist since Node 21. `scripts/run-tests.mjs` now passes the file list explicitly.
- Skills synced from claude.ai didn't show up. On disk they are in `~/.claude/skills/synced/<org>_<account>/<skill>/`, one level deeper than assumed. The same synced skill in two accounts is now informational, not a conflict.
- Skills installed from a repository's root were saved without a tree SHA, so updates couldn't be detected. GitHub doesn't return it in `/git/trees/{commit}`; it's now taken from `commit.tree.sha`.
- Frontmatter values made only of digits were turned into numbers even when precision was lost (a SHA `000…` became `0`). They're now converted only when the number is exact.

### New

- **Updates:**
  - *Check for Updates* compares the installed tree SHA with the one of the same sub-folder at the installed ref. It costs 2 API calls per repository+ref, and none when the skill is pinned to a commit.
  - "update available" is shown in the tree and the dashboard.
  - *Update…* downloads the new version to staging and shows the file diff (added, modified and removed, computed from blob SHAs without downloading the installed version), local changes since the install and the security review. From there, *Compare Files…* opens each file's diff. On confirmation it replaces the folder and keeps a backup.
  - The `skillsManager.checkForUpdatesOnStartup` setting (off by default) checks on startup, at most every 12 hours, and uses the cache the rest of the time.
- **`gh skill` provenance:** `metadata.github-repo`, `github-path`, `github-ref`, `github-tree-sha` and `github-pinned` are read from SKILL.md (checked with gh 2.102.0). Those skills can be checked and updated too.
- **Copy or move** a skill between folders (*Copy or Move to…*). Before writing, it shows which agents gain and lose it, names that would end up duplicated, and files that lose their execute bit. The lock entry is kept. A moved original goes to the backup. Symlinks and read-only skills can be copied but not moved.
- **Monorepos:**
  - parent folders up to the repository root: `.claude/skills` for Claude Code and `.agents/skills` for Codex;
  - nested folders: `.claude/skills` for Claude Code, with its own namespace and no name conflicts; `.cursor/skills` and `.agents/skills` for Cursor;
  - for Copilot, the parent repository's root when `chat.useCustomizationsInParentRepositories` is on.

  Settings: `skillsManager.scanParentFolders` and `skillsManager.scanNestedFolders`.
- `npm run test:e2e`: runs the extension inside real VS Code or Cursor, with a temporary profile and a local proxy.

## 0.1.0 — 2026-10-18

First version (MVP).

- Agent Skills inventory for Claude Code, Cursor, Codex and GitHub Copilot (global, workspace and admin).
- Per-agent visibility matrix, duplicate detection, validation against the agentskills.io spec.
- Install from GitHub with analysis, staging, security review, backup and rollback.
- Safe uninstall (recoverable backup; for symlinks, only the link).
- Side bar, Webview dashboard and Workspace Trust support.
