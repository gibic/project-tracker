import type { ID } from '@/domain/shared/types'
import type { TaskStatus } from '@/domain/tasks/task'

/**
 * Link that opens a task on its project board (see `OpenTaskFromUrl`). Done tasks may be older than
 * the board's done limit, so their links load every done task.
 */
export const taskHref = (projectId: ID, taskId: ID, status?: TaskStatus): string =>
  `/projects/${projectId}?task=${taskId}${status === 'done' ? '&done=all' : ''}`
