# Agent-team mode

Instead of short-lived subagents, each enabled role becomes a **teammate**: a separate Claude Code session that keeps its context for the whole run. The user can watch each one and talk to it directly. Agent teams are experimental in Claude Code and cost more tokens, because every teammate is a full session. Claude Code docs: https://code.claude.com/docs/en/agent-teams

## Requirements

- **Agent teams enabled:** `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, in the environment or in a settings file under `env`. Check it with `echo "${CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS:-}"`. If it isn't `1`, explain how to enable it (below) and ask whether to continue in subagents mode instead.
- **An interactive session:** teammates aren't spawned in `claude -p`.
- **One team per session.** Teammates can't start teams of their own.

How the user enables it:

- for one session: `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 claude`;
- always: `{ "env": { "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1" } }` in `~/.claude/settings.json` or in the project's `.claude/settings.local.json`.

While agent teams are enabled, Claude may also start a teammate whenever it gives a subagent a name, in any conversation.

Teammates run inside the main terminal by default: ↑/↓ selects one in the agent panel and Enter opens it. To give each one its own pane, set `"teammateMode": "auto"` in `~/.claude/settings.json` and run Claude Code inside tmux or iTerm2.

## How the run changes

Everything in `SKILL.md` still applies (task folder, phases, gates, fix loops, delivery), with these differences.

1. **Spawn the team after the brief is approved:** one teammate per enabled role, named after the role id, with the role's `agent` as its agent type and the role's `model` when it sets one. Tell the user the names, so they can talk to each teammate.
   - Teammates don't get the `skills` of their agent definition. When the role lists `skills`, tell the teammate to load them with the Skill tool.
   - The spawn prompt says who it is, where the task folder is, and that work arrives from you phase by phase: it must wait for your message before starting.
2. **Shared task list:** if you have the task tools, create one task per phase, in phase order, each blocked by the previous one and assigned to the phase's roles. For a gate, create the next phase's task only after the user approves. Without the task tools, coordinate by messages only.
3. **Hand-offs:** message each role its phase's job, using the same prompts as in subagents mode. Roles send their report back to you as a message, and you save it in the task folder, as in subagents mode. Read-only roles can't write files.
4. **Fix loops:** QA may message the developer directly with the failing items, and the developer messages QA when they're fixed. You count the rounds against `maxFixLoops` and keep the user informed.
5. **Review:** review roles work in parallel.
6. **Finish:** after delivering, ask each teammate to shut down, by name.

## Limits

- Two teammates must never edit the same file: only the develop role edits product code, and QA edits only test files.
- `/resume` doesn't bring back in-process teammates, so finish a run in one session.
- Permission prompts from teammates show up in the lead's session.
