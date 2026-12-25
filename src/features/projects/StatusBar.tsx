import type { Progress } from '@/domain/tasks/progress'
import type { TaskStatus } from '@/domain/tasks/task'

import { cn } from '@/utilities/ui'

/** Segment look per status, in the order they are drawn (finished work first). */
const SEGMENTS: { status: TaskStatus; label: string; className: string }[] = [
  { status: 'done', label: 'done', className: 'bg-foreground' },
  { status: 'review', label: 'in review', className: 'bg-highlight ring-1 ring-inset ring-foreground' },
  {
    status: 'in_progress',
    label: 'in progress',
    className:
      'ring-1 ring-inset ring-foreground bg-[repeating-linear-gradient(135deg,var(--foreground)_0_2px,transparent_2px_5px)]',
  },
  { status: 'todo', label: 'to do', className: 'bg-border' },
]

const summaryOf = ({ byStatus, done, total }: Progress) =>
  `${done} of ${total} done, ${byStatus.review} in review, ${byStatus.in_progress} in progress, ${byStatus.todo} to do`

/** A project's tasks as one bar split by status: done, review, in progress, to do. */
export function StatusBar({
  progress,
  showCounts = true,
  className,
}: {
  progress: Progress
  /** Adds a "13/18 done · 5 review · 0 doing" line under the bar. */
  showCounts?: boolean
  className?: string
}) {
  const { byStatus, total, done } = progress
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div role="img" aria-label={summaryOf(progress)} className="flex h-3 gap-0.5">
        {total === 0 ? (
          <span className="flex-1 bg-border" />
        ) : (
          SEGMENTS.filter(({ status }) => byStatus[status] > 0).map(({ status, className: segment }) => (
            <span
              key={status}
              className={cn('min-w-1', segment)}
              style={{ flexGrow: byStatus[status], flexBasis: 0 }}
            />
          ))
        )}
      </div>
      {showCounts && (
        <span aria-hidden className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {done}/{total} done · {byStatus.review} review · {byStatus.in_progress} doing
        </span>
      )}
    </div>
  )
}

/** Key for the status bar's segments. */
export function StatusLegend({ className }: { className?: string }) {
  return (
    <div className={cn('flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground', className)}>
      {SEGMENTS.map(({ status, label, className: segment }) => (
        <span key={status} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={cn('h-2.5 w-3.5', segment)} />
          {label.charAt(0).toUpperCase() + label.slice(1)}
        </span>
      ))}
    </div>
  )
}

/** Percent done as a large figure. */
export function PercentDone({ percent, className }: { percent: number; className?: string }) {
  return (
    <span className={cn('font-display font-extrabold leading-none tracking-[-0.03em] tabular-nums', className)}>
      {percent}
      <span className="text-[0.5em]">%</span>
    </span>
  )
}
