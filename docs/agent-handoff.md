# Handing tasks to coding agents

Add the snippet below to the `CLAUDE.md` (or `AGENTS.md`) of each repository whose work you track here. It tells an agent with the project-tracker MCP server connected how to pick up a task, and where to stop.

Before you hand a task over:

- Give the task a description (the goal) and **Done when** (acceptance criteria). `get_task_brief` reports the task as not ready without them.
- Set the project's **Repository** (edit the project), so the brief names it.
- Tag the spec note `spec` and link it to the project, or to the task when it only covers that task.

Then start the agent with the task id, for example: `Work on tracker task 73.`

With the [GitHub webhook](../README.md#github-webhook) set up, the pull request shows up on the task as soon as it is opened, and merging it moves the task to Done.

## Snippet

```markdown
## Project tracker

Work comes from the project tracker (MCP server `project-tracker`). When asked to work on a tracker task:

1. Call `get_task_brief` with the task id before anything else. If `readiness.missing` is not empty, ask me for those fields before writing code.
2. The acceptance criteria are the definition of done. Read the spec notes in the brief; they win over guesses.
3. Move the task to `in_progress` when you start, and tick its checklist items as you finish them.
4. Work on a branch. Put the brief's `reference` (for example `tracker-task:73`) in the pull request description.
5. When every acceptance criterion is met and the checks pass, open the pull request and move the task to `review`. Do not mark it done; merging the pull request does that.
6. If you get stuck or the criteria turn out to be wrong, say so in the pull request or ask me. Do not change the acceptance criteria yourself.
```
