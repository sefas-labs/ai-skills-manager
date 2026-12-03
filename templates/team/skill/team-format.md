# team.json (version 1)

The team the `/team` skill runs with. It lives in `.claude/team.json` in a project, or in `~/.claude/team.json` for every project; the project file wins. Without either, `/team` uses `default-team.json` next to `SKILL.md`.

The AI Skills Manager extension edits this file visually (**Team** tab). You can also edit it by hand.

```json
{
  "version": 1,
  "mode": "subagents",
  "maxFixLoops": 2,
  "phases": [
    { "id": "brief", "title": "Brief", "gate": true, "fallback": "lead" },
    { "id": "design", "title": "Design", "gate": true, "fallback": "principal-dev" },
    { "id": "develop", "title": "Develop", "gate": false, "fallback": "lead" },
    { "id": "test", "title": "Test", "gate": false, "fallback": "lead" },
    { "id": "review", "title": "Review", "gate": false, "fallback": "lead" }
  ],
  "roles": [
    { "id": "architect", "title": "software architect", "phase": "design", "enabled": true, "agent": "architect", "model": "opus" },
    { "id": "principal-dev", "title": "principal developer", "phase": "develop", "enabled": true, "agent": "principal-dev", "skills": ["senior-dev"] },
    { "id": "qa", "title": "QA engineer", "phase": "test", "enabled": true, "agent": "agent-skills:test-engineer" }
  ]
}
```

## Top level

| Field | Meaning |
|---|---|
| `version` | Always `1`. |
| `mode` | `"subagents"` (default): each role runs as a subagent and reports back to the lead. `"agent-team"`: each role is a teammate in an agent team (experimental, see `agent-team-mode.md`). |
| `maxFixLoops` | How many test → fix → test rounds run before the lead asks you. 0 to 5; default 2. |
| `phases` | The workflow, in order. |
| `roles` | The team. |

## Phases

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and single hyphens; unique. `brief`, `design`, `develop`, `test` and `review` have a built-in job. Any other id is a custom phase. |
| `title` | Display name. Defaults to the id. |
| `gate` | `true`: the lead stops for your approval after this phase. Default `false`. |
| `fallback` | Who runs the phase when none of its roles is enabled: a role id, `"lead"` (the main conversation) or `"skip"`. Default `"lead"`. |
| `instructions` | Extra instructions for the phase's roles. A custom phase needs them: they are its job. |

## Roles

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and single hyphens; unique; not `lead` or `skip`. It is also the teammate's name in agent-team mode. |
| `title` | What the role is called in its prompt ("You are the <title> of the team"). Defaults to the id. |
| `phase` | The id of the phase the role works in. |
| `enabled` | `false` keeps the role in the file but out of the team. Default `true`. |
| `agent` | The subagent that plays the role: the `name` of a file in `.claude/agents/` or `~/.claude/agents/`, or a plugin agent such as `agent-skills:test-engineer`. |
| `model` | Optional: `opus`, `sonnet`, `haiku` or `fable`. Overrides the agent's own model for this role. |
| `skills` | Optional: skills the role loads before it starts, such as `senior-dev`. |

Several roles can share a phase (for example a code reviewer and a security reviewer in `review`). A role can only be in one phase; to have someone in two phases, add two roles that use the same agent.
