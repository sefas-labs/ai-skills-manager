# AI Skills Manager

**See which AI agent actually loads each Agent Skill, catch duplicates and broken skills, and install skills from GitHub with a security review.** Works in VS Code and compatible editors such as Cursor.

Claude Code, Cursor, Codex and GitHub Copilot read skills (`SKILL.md`) from overlapping folders, but no single folder reaches all four. This extension shows the whole picture in one place.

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

## Development

Requirements: Node 22+ (`@vscode/vsce` 4 and `ovsx` need it) and VS Code 1.90+.

```bash
npm install
npm run build        # esbuild → dist/
npm test             # unit + integration tests (Node test runner, simulated GitHub)
npm run test:smoke   # loads dist/extension.js against a simulated vscode API
npm run test:e2e     # runs the extension inside real VS Code (temporary profile, local proxy, real GitHub)
node test/e2e/run.mjs /Applications/Cursor.app/Contents/MacOS/Cursor   # same, in Cursor
npm run typecheck    # tsc with @types/vscode
npm run screenshots  # regenerates docs/images/ from demo data (headless Chrome)
```

### Run in VS Code

1. Open this folder in VS Code.
2. Press **F5** (*Run Extension*) to open an *Extension Development Host* window with the extension loaded. *Run Extension (clean profile)* starts it without your other extensions.
3. To see some data, create a test skill:
   ```bash
   mkdir -p ~/.agents/skills/hello && printf -- '---\nname: hello\ndescription: Says hello. Use it for testing.\n---\nSay hello.\n' > ~/.agents/skills/hello/SKILL.md
   ```
4. Try a real install with `https://github.com/anthropics/skills`.

### Build the VSIX

```bash
npm run build -- --production
npm run package             # official: @vscode/vsce → ai-skills-manager-<version>.vsix
# without npm/vsce access:
npm run package:offline     # dependency-free packager (scripts/package-vsix.mjs)
```

Install: `code --install-extension ai-skills-manager-<version>.vsix`, or **Extensions: Install from VSIX…** in the command palette.

### Publish

VS Code installs from the Visual Studio Marketplace; Cursor and other VS Code forks install from [Open VSX](https://open-vsx.org). Pushing a tag `v<version>` runs [`.github/workflows/publish.yml`](.github/workflows/publish.yml), which tests, packages and publishes to both with **Trusted Publishing** (OIDC). No token is stored anywhere, and the run attaches the `.vsix` to a GitHub release.

**One-time setup** (docs checked on 3 Dec 2026: [VS Code](https://code.visualstudio.com/api/working-with-extensions/publishing-extension), [Open VSX](https://github.com/eclipse/openvsx/wiki/Trusted-Publishing)):

1. **Marketplace:** [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage) → publisher `sefas-labs` → **Trusted Publishing** → *Create*:

   | Field | Value |
   |---|---|
   | Repository owner | `sefas-labs` |
   | Repository | `ai-skills-manager` |
   | Workflow | `publish.yml` |
   | Environment | `release` |

   For a private repository, the workflow has to run within 48 hours of creating the policy.
2. **Open VSX:** [open-vsx.org → Settings → Trusted Publishers](https://open-vsx.org/user-settings/trusted-publishers) → namespace `sefas-labs` → *GitHub Actions*, with the same four values. You need to own the namespace, and the extension needs one active version published with a token (0.3.0 already is). For a private repository, the dialog shows a one-time registration code: save it as the repository secret `OVSX_REGISTRATION_CODE` before the first run.
3. **GitHub:** *Settings → Environments → New environment* `release`. You can add yourself as a required reviewer, so that every publish waits for your OK.

**Each release:**

```bash
# 1. Set "version" in package.json and add its section to CHANGELOG.md (## <version> — <date>)
# 2. Commit and push, and wait for CI to pass
git tag v<version> && git push origin v<version>
```

The run fails without publishing anything if the tag doesn't match `package.json`. Publishing an existing version again is skipped (`--skip-duplicate`), so a failed run can be re-run.

**By hand, as a fallback:** `npm run package` produces `ai-skills-manager-<version>.vsix`. Upload it at [marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage) → *⋯* → *Update*, and run `OVSX_PAT=<token> npm run publish:openvsx` for Open VSX. Publish from macOS or Linux, because publishing from Windows drops the execute bit.

### Test in Cursor

1. Install the VSIX: command palette → **Extensions: Install from VSIX…**, or `cursor --install-extension ai-skills-manager-<version>.vsix`.
2. Checklist:
   - [ ] The **AI Skills** icon appears in the side bar.
   - [ ] The matrix shows `~/.cursor/skills`, `~/.agents/skills`, `~/.claude/skills` and `~/.codex/skills` as read by Cursor.
   - [ ] Install a skill into `~/.cursor/skills` and check that it appears in **Cursor Settings → Rules & Skills** (or by typing `/` in the chat).
   - [x] Cursor 3.25.9 provides the `github` auth provider (verified with `test:e2e`). Without signing in, the extension keeps working (limit of 60 requests/hour).
   - [ ] Remove the skill and check that Cursor no longer sees it.

## Known limitations

- MCP: editing covers the name, command and arguments, or URL; `env` and `headers` values are edited by hand (their values never reach the dashboard). `~/.claude.json` (use `claude mcp`), JSON files with comments and TOML values spread over several lines are not edited. Enable/disable only for Codex; the other agents do it in their own UI. The extension never starts an MCP server, so it doesn't check whether one works.
- Not covered: Cursor user rules (kept in its settings), skills contributed by VS Code extensions. Cursor's built-in skills folder and the layout of claude.ai synced plugins were observed on disk, not documented.
- The Commands tab:
  - Claude Code: plugin commands don't come from managed settings or `--plugin-dir` (the skill inventory does read managed settings). Sub-folders of a plugin's `commands/` are not walked, because the docs don't say how they are named;
  - Cursor, Codex and Copilot: command and prompt folders are read at their top level only. Cursor's command folders and Copilot's profile prompt folder are observed, not documented (⚠️). Copilot CLI's own commands are not listed.
- GitHub only (no GitLab or Bitbucket). In huge repositories the file tree may come back truncated.
- Every dialog flow is tested end to end with the bundled extension and a simulated editor. A manual pass in the real editors is still listed under *Pendiente de prueba manual* in `docs/ANALISIS.md`.
- The proxy was verified with `http.proxy` in VS Code 1.140 and Cursor 3.25.9 (based on VS Code 1.128). In older VS Code versions, `fetch` may not honor it.
- Team builder: the `/team` run itself is Claude following the skill's instructions; the extension can't test it. The Team tab uses the first workspace folder, doesn't list plugin agents (type `plugin:agent` by hand), and doesn't see `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` when it's set in a shell or in managed settings.

## License

[MIT](LICENSE). The dashboard bundles [Codicons](https://github.com/microsoft/vscode-codicons) (icon font © Microsoft, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
