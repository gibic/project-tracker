import type { AppContext } from '../context'
import type { Note, NoteSummary } from '@/domain/notes/note'
import type { Project } from '@/domain/projects/project'
import type { ID } from '@/domain/shared/types'
import type { Task } from '@/domain/tasks/task'

import { NotFoundError } from '@/domain/shared/errors'
import {
  briefReadiness,
  clipSpecBody,
  MAX_BRIEF_SPECS,
  SPEC_TAG,
  taskReference,
  type BriefReadiness,
} from '@/domain/tasks/brief'
import { requireProject } from '../projects/useCases'
import { getTaskDependencies, type TaskDependencies } from './dependencies'

/** A spec note in a brief. `truncated` means the body was cut; get_note returns all of it. */
export type BriefSpec = Note & { truncated: boolean }

export interface TaskBrief {
  /** Put this in the PR description (or branch name) so the work links back to the task. */
  reference: string
  task: Task
  project: Pick<Project, 'id' | 'name' | 'description' | 'repo' | 'status'>
  /** Spec notes (tagged `spec`), bodies cut at `MAX_BRIEF_SPEC_CHARS`: those linked to the task first, then the project's. */
  specs: BriefSpec[]
  /** Spec notes left out because of `MAX_BRIEF_SPECS`; read them with get_note. */
  moreSpecs: NoteSummary[]
  /** Other notes linked to the task, without bodies. */
  relatedNotes: NoteSummary[]
  /** Tasks this one is blocked by and tasks waiting on it, from any project. */
  dependencies: TaskDependencies
  readiness: BriefReadiness
}

/** Everything an agent needs to start a task, in one read. */
export const getTaskBrief = async (ctx: AppContext, id: ID): Promise<TaskBrief> => {
  const task = await ctx.tasks.findById(id)
  if (!task) throw new NotFoundError('Task', id)
  const project = await requireProject(ctx, task.projectId)

  const [taskNotes, projectSpecs, dependencies] = await Promise.all([
    ctx.notes.list({ taskIds: [task.id] }),
    ctx.notes.list({ projectId: project.id, tag: SPEC_TAG }),
    getTaskDependencies(ctx, task.id),
  ])
  const taskSpecs = taskNotes.filter((n) => n.tags.includes(SPEC_TAG))
  const specSummaries = [...taskSpecs, ...projectSpecs.filter((n) => !taskSpecs.some((t) => t.id === n.id))]

  const specs = (
    await Promise.all(specSummaries.slice(0, MAX_BRIEF_SPECS).map((n) => ctx.notes.findById(n.id)))
  )
    .filter((n): n is Note => n !== null)
    .map((note) => ({ ...note, ...clipSpecBody(note.body) }))

  return {
    reference: taskReference(task.id),
    task,
    project: {
      id: project.id,
      name: project.name,
      description: project.description,
      repo: project.repo,
      status: project.status,
    },
    specs,
    moreSpecs: specSummaries.slice(MAX_BRIEF_SPECS),
    relatedNotes: taskNotes.filter((n) => !n.tags.includes(SPEC_TAG)),
    dependencies,
    readiness: briefReadiness(task, project.repo, specSummaries.length, dependencies.blocked),
  }
}
