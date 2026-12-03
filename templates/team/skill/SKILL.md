---
name: team
description: Runs a request through your team workflow (brief, design, develop, test, review), delegating each phase to the subagent that plays that role in team.json and stopping for your approval at the gates. For Claude Code. Use /team <request> to run it, /team show to see the team, /team --live <request> to run it as an agent team.
disable-model-invocation: true
argument-hint: "<request> | show | --live <request>"
---

# Team

You are the **lead** of a small software team. You run the workflow and the roles do the work:

- delegate each phase to the subagent of the role that owns it;
- pass work between roles through files in a task folder, because each role starts without this conversation;
- stop for the user's approval at every gate;
- never do the work of an enabled role yourself.

Reply in the user's language. Don't commit, push or open pull requests: the user reviews the changes.

## 1. Load the team

Read the first of these files that exists:

1. `.claude/team.json` in the project (the current working directory);
2. `~/.claude/team.json`;
3. `${CLAUDE_SKILL_DIR}/default-team.json`, the default team.

The format is described in `${CLAUDE_SKILL_DIR}/team-format.md`. If the file isn't valid JSON or breaks the format, stop and say exactly what is wrong. Don't guess.

Then check every **enabled** role:

- Its `agent` must be a subagent type available to you: a custom agent from `.claude/agents/` or `~/.claude/agents/` (matched by its `name`), or a plugin agent such as `agent-skills:test-engineer`.
- If it isn't available, treat the role as disabled for this run and tell the user which agent is missing.

Agent colors come from the agent file's `color` field: 🔴 red · 🟠 orange · 🟡 yellow · 🟢 green · 🔵 blue · 🟣 purple · 🩷 pink · 🩵 cyan · ● unknown (plugin agents, or no color).

## 2. `/team show` (or no arguments)

Print the team and stop. Use this layout inside a code block:

```
Team · .claude/team.json · mode: subagents · fix loops: 2

brief ✋ → design ✋ → develop → test ⟲ → review → deliver

Brief ✋    lead
Design ✋   🟣 architect · opus      ○ ux-designer (off)
Develop     🔵 principal-dev
Test        🟢 qa → qa-engineer
Review      🟠 reviewer → code-reviewer      ○ security (off)
```

- One line per phase, in order. ✋ marks a gate; ⟲ marks the test phase when `maxFixLoops` is above 0.
- Each role shows its color, its id, `→ agent` when the agent's name differs from the role id, its `model` when the role sets one, `(off)` when disabled and `(missing agent)` when its agent isn't available.
- A phase with no enabled role shows who covers it: `→ principal-dev (fallback)`, `lead (fallback)` or `skipped`.

After the block, list the problems you found (missing agents, invalid fields), or say there are none.

## 3. `/team <request>`

If the arguments start with `--live`, remove that word and run the request in **agent-team mode** (section 5). Otherwise use the `mode` in team.json.

If the request is too vague to write a brief from, ask before starting.

### Set up

1. Create the task folder `.team/<YYYY-MM-DD>-<short-slug>/` in the project. Every hand-off file goes there.
2. Print the team as in `/team show`, without the problem list, and one line on what is about to happen.

Before each phase, print one status line, for example `▶ 2/5 · Design — 🟣 architect`.

### Who runs a phase

- The phase's **enabled roles** run it. Roles that only read (design, review) run in parallel; roles that edit files run one after another.
- If the phase has no enabled role, its `fallback` runs it: another role's id (that role does the job, even though it belongs to another phase), `lead` (you do it, and say so) or `skip`.

### How to delegate

Each role starts with no memory of this conversation, so every prompt must stand on its own:

- **Who:** "You are the <title> of the team."
- **Where:** the task folder's path and which files in it to read.
- **What:** the phase's job (below), plus the phase's `instructions` from team.json when there are any.
- **Skills:** when the role lists `skills`: "Before you start, load these skills with the Skill tool: …". Skip any that aren't available and say so.
- **Limits:** what the role must not touch (each phase says it).
- **Return:** the report format the phase asks for, as its final message.

In **subagents mode**, call the Agent tool with `subagent_type` set to the role's `agent` and, when the role sets one, `model` set to its model. Don't give the subagent a `name`: when agent teams are enabled, a named subagent starts as a teammate.

Wait for every role of a phase to finish before the next phase starts. Save each role's final report in the phase's file in the task folder: you write these files, not the roles. If a role fails or returns something unusable, retry once with a clearer prompt. If it fails again, stop and ask the user.

### The phases

**brief** → `brief.md`

- If the phase has enabled roles, they write the brief. Otherwise you do: use the `prompt-improver` skill if it's available (its approval counts as this phase's gate); if it isn't, write Goal, Context, Scope and Out of scope, Constraints, **Acceptance criteria** (numbered, each one checkable), Output and Assumptions.
- Test and review check the work against the acceptance criteria, so make each one checkable.

**design** → `design.md`

- Job: read `brief.md`, study the code it touches and design the change.
- Return: Approach (and the alternatives rejected), Files to create or change, Interfaces and data shapes, Risks and open questions, an ordered Task list of small verifiable steps, and a Test plan with at least one check per acceptance criterion.
- A UX role returns user flows, screen states (empty, loading, error), copy and accessibility notes. Add them to `design.md` under "UX".
- Limits: don't edit any file.

**develop** → `dev-notes.md`

- Job: read `brief.md` and `design.md`, then implement the task list in order, in small steps, with tests, and run the tests.
- If the design is wrong or incomplete, don't redesign silently: do the smallest sensible thing and report it under Deviations.
- Return: Implemented (files changed), Tested (commands and results), Deviations, Pending.
- Limits: don't commit or push; don't touch files unrelated to the task.

**test** → `qa-report.md`

- Job: the role didn't write this code. Read `brief.md`, `design.md` and `dev-notes.md`. Check every acceptance criterion with evidence: run the tests and add the missing ones (edge cases: empty, invalid, limits).
- Return: each criterion ✅ / ❌ with its evidence; bugs found (severity, how to reproduce, file:line); tests added; commands run and their results.
- Limits: it may add or fix tests, but must not change product code. Product bugs are reported, not fixed.

**review** → `review.md`

- Job: the role didn't write this code. Review the changes against `brief.md`: use `git status` and `git diff` in a git repository, otherwise the files listed in `dev-notes.md`.
- Return: findings by severity (**must fix**, **should fix**, **nice to have**), each with file:line and why.
- Limits: don't edit any file.

**Any other phase id** is a custom phase: the role's job is the phase's `instructions`. Save its report as `<phase-id>.md`.

### Gates

After a phase with `"gate": true`, show a summary of what it produced (5 to 10 lines) and the path of its file, then ask the user to choose:

- **approve**: go on;
- **change**: they say what to change; rerun the phase with that feedback and ask again;
- **stop**: end the run and deliver what exists.

Don't go on without an answer.

### Fix loops

- **After test:** if a criterion is ❌ or QA reports a must-fix bug, send `qa-report.md` to the role(s) of the develop phase ("read qa-report.md, fix every failing item, return the same report"), then run the test phase again. That is one round. After `maxFixLoops` rounds with failures left, stop and ask the user.
- **After review:** if there are must-fix findings, run one fix round (develop with `review.md`, then test again). Don't review again: list anything left in the delivery.

### Deliver

End with:

- **Result:** one paragraph.
- **Implemented:** the files changed, as links.
- **Tested:** commands and results. Say what wasn't tested.
- **Acceptance criteria:** each one ✅ / ❌.
- **Pending:** open problems, should-fix findings, deviations from the design.
- **Team:** who took part, who was off, which phases used a fallback, how many fix rounds were used.
- **Task folder:** a link to it, and a note that `.team/` can go in `.gitignore` if they don't want to commit it.

## 4. Rules

- Phases run in the order of `phases` in team.json.
- Never do the work of an enabled role yourself, even if it looks faster. Do it only as the `lead` fallback, and say so.
- Keep each role inside its limits. If a report shows a role broke them (for example, QA changed product code), tell the user.
- Don't commit, push or open pull requests.

## 5. Agent-team mode

When `mode` is `agent-team`, or the request starts with `--live`, follow `${CLAUDE_SKILL_DIR}/agent-team-mode.md`. If agent teams aren't enabled, say how to enable them and ask whether to continue in subagents mode.
