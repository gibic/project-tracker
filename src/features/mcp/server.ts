import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'

import type { AppContext } from '@/application/context'

import { getDashboard } from '@/application/dashboard/getDashboard'
import { createNote, deleteNote, getNote, listNotes, listTags, updateNote } from '@/application/notes/useCases'
import {
  createProject,
  deleteProject,
  BOARD_DONE_LIMIT,
  getProjectBoard,
  listProjects,
  setProjectArchived,
  updateProject,
} from '@/application/projects/useCases'
import { search } from '@/application/search/useCases'
import { getTaskBrief, type TaskBrief } from '@/application/tasks/brief'
import { addTaskBlocker, getTaskDependencies, removeTaskBlocker } from '@/application/tasks/dependencies'
import {
  addChecklistItem,
  createTask,
  deleteTask,
  moveChecklistItem,
  moveTask,
  removeChecklistItem,
  updateChecklistItem,
  updateTask,
} from '@/application/tasks/useCases'
import { PROJECT_COLORS } from '@/domain/projects/project'
import { MAX_SEARCH_LIMIT, MAX_SEARCH_QUERY, SEARCH_KINDS } from '@/domain/search/search'
import { isDomainError } from '@/domain/shared/errors'
import { SPEC_TAG } from '@/domain/tasks/brief'
import { CHECKLIST_MAX_ITEMS, CHECKLIST_TEXT_MAX } from '@/domain/tasks/checklist'
import { TASK_RECURRENCES } from '@/domain/tasks/recurrence'
import { TASK_PRIORITIES, TASK_STATUSES } from '@/domain/tasks/task'
import { RESTRICTED_MCP_POLICY, type McpPolicy } from './policy'

/*
 * MCP tools for LLM agents. Every tool calls an application use case, so agents get
 * the same rules as the workspace UI (owner scoping, archived projects, completedAt,
 * unique note titles, wiki-link keys). Results are JSON text; dates are ISO strings.
 */

const instructions = (policy: McpPolicy) => `Personal project tracker and knowledge base.
- Projects contain tasks. Task status is one of: ${TASK_STATUSES.join(', ')}. Archived projects are read-only until restored.${
  policy.allowDone
    ? ''
    : '\n- When you finish a task, move it to review, not done: the owner checks the work and marks it done.' +
      ' Done tasks stay done: only the owner reopens them.'
}
- Tasks can hold an ordered checklist of subtasks ({ id, text, done }); edit it with the *_checklist_item tools.
- A task can be blocked by other tasks, in any project (add_task_blocker). It stays blocked until they are done; do not start a blocked task.
- Notes are markdown. Link other notes with [[Note Title]]; titles are unique (case-insensitive). Notes can reference projects and tasks by id.
- Use search to find projects, tasks and notes by words in their title, description or body.
- Use get_project to see a project's tasks and notes, get_dashboard for overdue / due-soon / in-progress / in-review work.
- Before working on a task, call get_task_brief: it has the acceptance criteria, the project's repo and the spec notes (notes tagged ${SPEC_TAG}), and says what is missing.`

/** Steps for an agent picking up a task; the last one follows the policy on finishing. */
const howToWork = (brief: TaskBrief, policy: McpPolicy): string[] => [
  ...(brief.project.status === 'archived'
    ? ['The project is archived, so its tasks cannot change. Ask the owner to restore it before starting.']
    : []),
  ...(brief.task.status === 'review' || brief.task.status === 'done'
    ? [`The task is already in ${brief.task.status}. Check with the owner before doing more work on it.`]
    : []),
  ...(brief.readiness.blocked
    ? [
        'The task is blocked: a task in dependencies.blockedBy is not done yet. Do not start it until every ' +
          'blocker is done, unless the owner tells you to.',
      ]
    : []),
  ...(brief.readiness.missing.length === 0
    ? []
    : ['Readiness lists missing fields. Ask the owner to fill them in before writing code; do not write them yourself.']),
  'Treat the acceptance criteria as the definition of done; read the spec notes before starting.',
  'Move the task to in_progress when you start, and tick checklist items as you finish them.',
  `Put ${brief.reference} in the pull request description so the work links back to this task.`,
  policy.allowDone
    ? 'When every acceptance criterion is met, move the task to review if a person should check it, otherwise to done.'
    : 'When every acceptance criterion is met, move the task to review. The owner checks it and marks it done.',
]

const id = (entity: string) => z.string().min(1).describe(`${entity} id`)
const projectColor = z.enum(PROJECT_COLORS)
const taskPriority = z.enum(TASK_PRIORITIES)
const dueDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a calendar day as YYYY-MM-DD, without a time')
  .describe('Calendar day as YYYY-MM-DD')
const recurrence = z
  .enum(TASK_RECURRENCES)
  .describe('Repeat schedule. Completing the task creates the next occurrence in todo with the next due date')
const tags = z.array(z.string()).describe('Tags; normalized to lowercase kebab-case')

const READ = { readOnlyHint: true, openWorldHint: false } as const
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] })

/** Runs a use case and turns business-rule failures into tool errors the agent can act on. */
const run = async (execute: () => Promise<unknown>): Promise<CallToolResult> => {
  try {
    const result = await execute()
    return text(result === undefined ? 'Done.' : JSON.stringify(result, null, 2))
  } catch (error) {
    if (isDomainError(error)) return { ...text(error.message), isError: true }
    console.error('[mcp]', error)
    return { ...text('Unexpected server error.'), isError: true }
  }
}

export const createMcpServer = (ctx: AppContext, policy: McpPolicy = RESTRICTED_MCP_POLICY): McpServer => {
  const server = new McpServer({ name: 'project-tracker', version: '1.0.0' }, { instructions: instructions(policy) })
  // Without allowDone the schema itself leaves out done, so agents see the allowed values up front,
  // and the use cases refuse to move a task out of done, so agents cannot undo the owner's approval.
  const taskStatus = policy.allowDone
    ? z.enum(TASK_STATUSES)
    : z
        .enum(TASK_STATUSES.filter((status) => status !== 'done'))
        .describe('Agents cannot set done or reopen a done task; move finished work to review for the owner to approve')
  const statusChange = { canReopen: policy.allowDone }

  // Dashboard

  server.registerTool(
    'get_dashboard',
    {
      title: 'Dashboard',
      description: 'Active projects with progress, overdue / due-soon / in-progress / in-review tasks, recent notes and totals.',
      annotations: READ,
    },
    () => run(() => getDashboard(ctx)),
  )

  // Search

  server.registerTool(
    'search',
    {
      title: 'Search',
      description:
        'Full-text search over project names and descriptions, task titles and descriptions, and note titles ' +
        'and markdown bodies. Every word must match the start of a word (English stemming, so "plans" finds ' +
        '"planning"); title matches rank first. Returns up to `limit` results per kind with a short snippet. ' +
        'Includes archived projects and their tasks. Use get_note / get_project for full content.',
      inputSchema: z.object({
        query: z.string().min(1).max(MAX_SEARCH_QUERY),
        kinds: z.array(z.enum(SEARCH_KINDS)).optional().describe('Limit to these kinds; defaults to all'),
        limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional().describe('Results per kind; defaults to 10'),
      }),
      annotations: READ,
    },
    (input) => run(() => search(ctx, input)),
  )

  // Projects

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: 'Lists projects with task progress. Archived projects are excluded unless includeArchived is true.',
      inputSchema: z.object({ includeArchived: z.boolean().optional() }),
      annotations: READ,
    },
    ({ includeArchived }) => run(() => listProjects(ctx, { includeArchived })),
  )

  server.registerTool(
    'get_project',
    {
      title: 'Get project',
      description:
        'A project with its tasks (board order), its notes, notes attached to each task, and dependencies ' +
        '(blocked by / blocks, keyed by task id). ' +
        `Open tasks are all included; done tasks only the newest ${BOARD_DONE_LIMIT} unless includeAllDone is true. ` +
        'hiddenDoneCount is the number of done tasks left out.',
      inputSchema: z.object({ projectId: id('Project'), includeAllDone: z.boolean().optional() }),
      annotations: READ,
    },
    ({ projectId, includeAllDone }) => run(() => getProjectBoard(ctx, projectId, { allDone: includeAllDone })),
  )

  server.registerTool(
    'create_project',
    {
      title: 'Create project',
      inputSchema: z.object({
        name: z.string().max(80),
        description: z.string().max(2000).optional(),
        color: projectColor.optional().describe('Defaults to slate'),
        repo: z.string().max(200).optional().describe('Code repository as owner/name or an http(s) URL; empty string clears it'),
      }),
      annotations: WRITE,
    },
    (input) => run(() => createProject(ctx, input)),
  )

  server.registerTool(
    'update_project',
    {
      title: 'Update project',
      description: 'Changes name, description, color or repo. Omitted fields keep their current value.',
      inputSchema: z.object({
        projectId: id('Project'),
        name: z.string().max(80).optional(),
        description: z.string().max(2000).optional(),
        color: projectColor.optional(),
        repo: z.string().max(200).optional().describe('Code repository as owner/name or an http(s) URL; empty string clears it'),
      }),
      annotations: WRITE,
    },
    ({ projectId, ...patch }) => run(() => updateProject(ctx, projectId, patch)),
  )

  server.registerTool(
    'set_project_archived',
    {
      title: 'Archive or restore project',
      description: 'Archived projects are hidden from the dashboard and their tasks cannot change.',
      inputSchema: z.object({ projectId: id('Project'), archived: z.boolean() }),
      annotations: { ...WRITE, idempotentHint: true },
    },
    ({ projectId, archived }) => run(() => setProjectArchived(ctx, projectId, archived)),
  )

  if (policy.allowDelete) {
    server.registerTool(
      'delete_project',
      {
        title: 'Delete project',
        description: 'Permanently deletes the project and all its tasks. Notes are kept but detached.',
        inputSchema: z.object({ projectId: id('Project') }),
        annotations: DESTRUCTIVE,
      },
      ({ projectId }) => run(() => deleteProject(ctx, projectId)),
    )
  }

  // Tasks

  server.registerTool(
    'get_task_brief',
    {
      title: 'Get task brief',
      description:
        'Everything needed to start a task in one read: the task (description, acceptance criteria, checklist), ' +
        `its project and repo, spec notes (tagged ${SPEC_TAG}, task-linked first; long bodies are cut, see truncated, read the rest with get_note), other linked notes, ` +
        'dependencies (tasks it is blocked by and tasks it blocks, from any project), ' +
        'readiness (missing required fields, optional ones not set, blocked), the reference to put in the PR, and how to work on it.',
      inputSchema: z.object({ taskId: id('Task') }),
      annotations: READ,
    },
    ({ taskId }) =>
      run(async () => {
        const brief = await getTaskBrief(ctx, taskId)
        return { ...brief, howToWork: howToWork(brief, policy) }
      }),
  )

  server.registerTool(
    'create_task',
    {
      title: 'Create task',
      description: 'Adds a task to the bottom of its status column. The project must be active.',
      inputSchema: z.object({
        projectId: id('Project'),
        title: z.string().max(200),
        description: z.string().max(5000).optional(),
        acceptanceCriteria: z
          .string()
          .max(5000)
          .optional()
          .describe('What "done" means, as markdown (usually a list). Agents check their work against it'),
        status: taskStatus.optional().describe('Defaults to todo'),
        priority: taskPriority.optional().describe('Defaults to medium'),
        dueDate: dueDate.optional(),
        recurrence: recurrence.optional().describe('Omit for a one-off task'),
        checklist: z
          .array(z.string().max(CHECKLIST_TEXT_MAX))
          .max(CHECKLIST_MAX_ITEMS)
          .optional()
          .describe('Checklist item texts (subtasks), in order'),
      }),
      annotations: WRITE,
    },
    (input) => run(() => createTask(ctx, input)),
  )

  server.registerTool(
    'update_task',
    {
      title: 'Update task',
      description:
        'Changes task fields. Omitted fields keep their current value; dueDate null clears it. ' +
        'A status change moves the task to the bottom of the new column. ' +
        'Completing a repeating task creates its next occurrence and clears recurrence on the completed one.',
      inputSchema: z.object({
        taskId: id('Task'),
        title: z.string().max(200).optional(),
        description: z.string().max(5000).optional(),
        acceptanceCriteria: z
          .string()
          .max(5000)
          .optional()
          .describe('What "done" means, as markdown (usually a list). Agents check their work against it'),
        status: taskStatus.optional(),
        priority: taskPriority.optional(),
        dueDate: dueDate.nullable().optional(),
        recurrence: recurrence.nullable().optional().describe('null stops repeating'),
      }),
      annotations: WRITE,
    },
    ({ taskId, ...patch }) => run(() => updateTask(ctx, taskId, patch, statusChange)),
  )

  server.registerTool(
    'move_task',
    {
      title: 'Move task',
      description:
        'Moves a task to a status column, optionally between two tasks already in that column. ' +
        'Without neighbours it goes to the bottom. Moving a repeating task to done creates its next occurrence.',
      inputSchema: z.object({
        taskId: id('Task'),
        status: taskStatus,
        beforeId: id('Task').optional().describe('Task that ends up directly above'),
        afterId: id('Task').optional().describe('Task that ends up directly below'),
      }),
      annotations: WRITE,
    },
    (input) => run(() => moveTask(ctx, input, statusChange)),
  )

  if (policy.allowDelete) {
    server.registerTool(
      'delete_task',
      {
        title: 'Delete task',
        description: 'Permanently deletes a task and detaches it from notes.',
        inputSchema: z.object({ taskId: id('Task') }),
        annotations: DESTRUCTIVE,
      },
      ({ taskId }) => run(() => deleteTask(ctx, taskId)),
    )
  }

  // Dependencies (blocked by / blocks)

  server.registerTool(
    'get_task_dependencies',
    {
      title: 'Get task dependencies',
      description:
        'Tasks this task is blocked by and tasks it blocks, each with title, status and project. ' +
        'blocked is true while a blocker is not done.',
      inputSchema: z.object({ taskId: id('Task') }),
      annotations: READ,
    },
    ({ taskId }) => run(() => getTaskDependencies(ctx, taskId)),
  )

  server.registerTool(
    'add_task_blocker',
    {
      title: 'Add task blocker',
      description:
        'Marks taskId as blocked by blockerId: blockerId must be done first. The blocker may be in any project; ' +
        "taskId's project must be active. Refused if it would make tasks wait on each other in a loop. Adding an existing blocker changes nothing.",
      inputSchema: z.object({ taskId: id('Task that waits'), blockerId: id('Task it waits on') }),
      annotations: { ...WRITE, idempotentHint: true },
    },
    (input) => run(() => addTaskBlocker(ctx, input)),
  )

  server.registerTool(
    'remove_task_blocker',
    {
      title: 'Remove task blocker',
      description: 'taskId no longer waits on blockerId. Removing a blocker that is not there changes nothing.',
      inputSchema: z.object({ taskId: id('Task that waits'), blockerId: id('Task it waits on') }),
      annotations: { ...WRITE, idempotentHint: true },
    },
    (input) => run(() => removeTaskBlocker(ctx, input)),
  )

  // Checklists (subtasks inside a task)

  server.registerTool(
    'add_checklist_item',
    {
      title: 'Add checklist item',
      description: 'Adds an unchecked item to the bottom of a task checklist. Returns the task with its checklist.',
      inputSchema: z.object({ taskId: id('Task'), text: z.string().max(CHECKLIST_TEXT_MAX) }),
      annotations: WRITE,
    },
    ({ taskId, text }) => run(() => addChecklistItem(ctx, taskId, { text })),
  )

  server.registerTool(
    'update_checklist_item',
    {
      title: 'Update checklist item',
      description: 'Checks or unchecks a checklist item, or changes its text. Omitted fields keep their value.',
      inputSchema: z.object({
        taskId: id('Task'),
        itemId: id('Checklist item'),
        text: z.string().max(CHECKLIST_TEXT_MAX).optional(),
        done: z.boolean().optional(),
      }),
      annotations: WRITE,
    },
    ({ taskId, itemId, ...patch }) => run(() => updateChecklistItem(ctx, taskId, itemId, patch)),
  )

  server.registerTool(
    'move_checklist_item',
    {
      title: 'Move checklist item',
      description:
        'Reorders a checklist item, optionally between two adjacent items of the same task. Without neighbours it goes to the bottom.',
      inputSchema: z.object({
        taskId: id('Task'),
        itemId: id('Checklist item'),
        beforeId: id('Checklist item').optional().describe('Item that ends up directly above'),
        afterId: id('Checklist item').optional().describe('Item that ends up directly below'),
      }),
      annotations: WRITE,
    },
    ({ taskId, itemId, ...neighbours }) => run(() => moveChecklistItem(ctx, taskId, itemId, neighbours)),
  )

  server.registerTool(
    'delete_checklist_item',
    {
      title: 'Delete checklist item',
      description: 'Removes an item from a task checklist.',
      inputSchema: z.object({ taskId: id('Task'), itemId: id('Checklist item') }),
      annotations: DESTRUCTIVE,
    },
    ({ taskId, itemId }) => run(() => removeChecklistItem(ctx, taskId, itemId)),
  )

  // Notes

  server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description: 'Note summaries (no body). Filter by title substring and/or tag.',
      inputSchema: z.object({ search: z.string().optional(), tag: z.string().optional() }),
      annotations: READ,
    },
    (filter) => run(() => listNotes(ctx, filter)),
  )

  server.registerTool(
    'list_tags',
    { title: 'List tags', description: 'All note tags with usage counts.', annotations: READ },
    () => run(() => listTags(ctx)),
  )

  server.registerTool(
    'get_note',
    {
      title: 'Get note',
      description:
        'A note with its markdown body, resolved [[wiki links]] (noteId null when the target does not exist yet), ' +
        'backlinks, and linked projects and tasks.',
      inputSchema: z.object({ noteId: id('Note') }),
      annotations: READ,
    },
    ({ noteId }) =>
      run(async () => {
        const { html: _html, ...detail } = await getNote(ctx, noteId)
        return detail
      }),
  )

  server.registerTool(
    'create_note',
    {
      title: 'Create note',
      inputSchema: z.object({
        title: z.string().max(200).describe('Unique per user, case-insensitive'),
        body: z.string().max(100_000).optional().describe('Markdown; use [[Title]] to link notes'),
        tags: tags.optional(),
        projectIds: z.array(z.string()).optional(),
        taskIds: z.array(z.string()).optional(),
      }),
      annotations: WRITE,
    },
    (input) => run(() => createNote(ctx, input)),
  )

  server.registerTool(
    'update_note',
    {
      title: 'Update note',
      description:
        'Changes note fields. Omitted fields keep their current value; arrays replace the current list. ' +
        'To edit part of the body, read it with get_note first and send the full new body.',
      inputSchema: z.object({
        noteId: id('Note'),
        title: z.string().max(200).optional(),
        body: z.string().max(100_000).optional(),
        tags: tags.optional(),
        projectIds: z.array(z.string()).optional(),
        taskIds: z.array(z.string()).optional(),
      }),
      annotations: WRITE,
    },
    ({ noteId, ...patch }) => run(() => updateNote(ctx, noteId, patch)),
  )

  if (policy.allowDelete) {
    server.registerTool(
      'delete_note',
      {
        title: 'Delete note',
        description: 'Permanently deletes a note. Links to its title from other notes become unresolved.',
        inputSchema: z.object({ noteId: id('Note') }),
        annotations: DESTRUCTIVE,
      },
      ({ noteId }) => run(() => deleteNote(ctx, noteId)),
    )
  }

  return server
}
