# Changelog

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
- `npm run publish:marketplace` and `npm run publish:openvsx`; release steps in the README.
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
