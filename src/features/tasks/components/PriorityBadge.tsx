import type { TaskPriority } from '@/domain/tasks/task'

import { cn } from '@/utilities/ui'
import { PRIORITY_LABELS } from '../labels'

const LEVEL: Record<TaskPriority, number> = { low: 1, medium: 2, high: 3, urgent: 4 }
const BAR_HEIGHTS = ['h-1.5', 'h-2', 'h-2.5', 'h-3']

/**
 * Priority as four signal bars, filled up to the level (urgent fills all four in the alert color).
 * Every task shows one, so priorities can be compared at a glance down a column.
 */
export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  const level = LEVEL[priority]
  const label = `${PRIORITY_LABELS[priority]} priority`
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex h-3 items-end gap-0.5">
      {BAR_HEIGHTS.map((height, index) => (
        <span
          key={height}
          className={cn(
            'w-[3px]',
            height,
            index >= level ? 'bg-border' : priority === 'urgent' ? 'bg-destructive-foreground' : 'bg-foreground',
          )}
        />
      ))}
    </span>
  )
}
