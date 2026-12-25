import type { AppContext } from '../context'
import type { ProjectWithProgress } from '../projects/useCases'
import type { NoteSummary } from '@/domain/notes/note'
import type { ProjectColor } from '@/domain/projects/project'
import type { TaskSummary } from '@/domain/tasks/task'

import { compareByUrgency, isDueSoon, isOverdue } from '@/domain/tasks/task'
import { listProjects } from '../projects/useCases'

export interface DashboardTask extends TaskSummary {
  projectName: string
  projectColor: ProjectColor
}

export interface Dashboard {
  projects: ProjectWithProgress[]
  overdue: DashboardTask[]
  dueSoon: DashboardTask[]
  inProgress: DashboardTask[]
  /** Finished by an agent (or you), waiting for you to check and move to done. */
  inReview: DashboardTask[]
  recentNotes: NoteSummary[]
  totals: { openTasks: number; doneThisWeek: number; notes: number }
}

const DAY_MS = 24 * 60 * 60 * 1000

export const getDashboard = async (ctx: AppContext): Promise<Dashboard> => {
  const now = ctx.clock.now()
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS)

  const [projects, recentNotes, noteCount] = await Promise.all([
    listProjects(ctx),
    ctx.notes.list({ limit: 6 }), // newest first
    ctx.notes.count(),
  ])
  const projectIds = projects.map((p) => p.id)
  // Open tasks only: every list below excludes done tasks, and done counts come from aggregates.
  const [open, doneThisWeek] = projectIds.length
    ? await Promise.all([
        ctx.tasks.listSummaries({ projectIds, excludeStatus: 'done' }),
        ctx.tasks.countCompletedSince(projectIds, weekAgo),
      ])
    : [[], 0]

  const byId = new Map(projects.map((p) => [p.id, p]))
  const withProject = (task: TaskSummary): DashboardTask => {
    const project = byId.get(task.projectId)
    return { ...task, projectName: project?.name ?? '', projectColor: project?.color ?? 'slate' }
  }

  return {
    projects,
    overdue: open.filter((t) => isOverdue(t, now, ctx.clock.timeZone)).sort(compareByUrgency).map(withProject),
    dueSoon: open.filter((t) => isDueSoon(t, now, ctx.clock.timeZone)).sort(compareByUrgency).map(withProject),
    inProgress: open
      .filter((t) => t.status === 'in_progress')
      .sort(compareByUrgency)
      .slice(0, 10)
      .map(withProject),
    inReview: open.filter((t) => t.status === 'review').sort(compareByUrgency).map(withProject),
    recentNotes,
    totals: {
      openTasks: open.length,
      doneThisWeek,
      notes: noteCount,
    },
  }
}
