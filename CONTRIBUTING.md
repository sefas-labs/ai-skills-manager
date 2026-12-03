# Contributing

How to build, test, package and publish AI Skills Manager. The project's working rules (security, verified provider docs, tests) are in [`.claude/skills/skills-manager-dev/SKILL.md`](.claude/skills/skills-manager-dev/SKILL.md), and the analysis, status and roadmap (in Spanish) are in [`docs/ANALISIS.md`](docs/ANALISIS.md).

## Setup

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

The build also produces the command line, `dist/cli.js` (source `src/cli.ts`, pure Node like `src/core`):

```bash
node dist/cli.js check --project-only            # review this repository
node dist/cli.js snapshot --project-only --out /tmp/base.json
node dist/cli.js check --project-only --baseline /tmp/base.json
```

Its tests are `test/integration/cli.test.ts` (in-process) and `test/smoke/cli.test.mjs` (the built file run as a process).

## Run in VS Code

1. Open this folder in VS Code.
2. Press **F5** (*Run Extension*) to open an *Extension Development Host* window with the extension loaded. *Run Extension (clean profile)* starts it without your other extensions.
3. To see some data, create a test skill:
   ```bash
   mkdir -p ~/.agents/skills/hello && printf -- '---\nname: hello\ndescription: Says hello. Use it for testing.\n---\nSay hello.\n' > ~/.agents/skills/hello/SKILL.md
   ```
4. Try a real install with `https://github.com/anthropics/skills`.

## Build the VSIX

```bash
npm run build -- --production
npm run package             # official: @vscode/vsce → ai-skills-manager-<version>.vsix
# without npm/vsce access:
npm run package:offline     # dependency-free packager (scripts/package-vsix.mjs)
```

Install: `code --install-extension ai-skills-manager-<version>.vsix`, or **Extensions: Install from VSIX…** in the command palette.

## Publish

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

## Test in Cursor

1. Install the VSIX: command palette → **Extensions: Install from VSIX…**, or `cursor --install-extension ai-skills-manager-<version>.vsix`.
2. Checklist:
   - [ ] The **AI Skills** icon appears in the side bar.
   - [ ] The matrix shows `~/.cursor/skills`, `~/.agents/skills`, `~/.claude/skills` and `~/.codex/skills` as read by Cursor.
   - [ ] Install a skill into `~/.cursor/skills` and check that it appears in **Cursor Settings → Rules & Skills** (or by typing `/` in the chat).
   - [x] Cursor 3.25.9 provides the `github` auth provider (verified with `test:e2e`). Without signing in, the extension keeps working (limit of 60 requests/hour).
   - [ ] Remove the skill and check that Cursor no longer sees it.
