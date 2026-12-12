import { GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestIcon, type LucideIcon } from 'lucide-react'

import type { PullRequestState } from '@/domain/tasks/pullRequests'
import type { Task } from '@/domain/tasks/task'

import { Badge, type BadgeProps } from '@/components/ui/badge'
import { SectionHeading } from '../../shared/headings'

const STATE: Record<PullRequestState, { label: string; icon: LucideIcon; variant: BadgeProps['variant'] }> = {
  open: { label: 'Open', icon: GitPullRequestIcon, variant: 'outline' },
  merged: { label: 'Merged', icon: GitMergeIcon, variant: 'success' },
  closed: { label: 'Closed', icon: GitPullRequestClosedIcon, variant: 'secondary' },
}

/** Pull requests linked by the GitHub webhook. Read-only; shown only when there are any. */
export function TaskPullRequests({ task }: { task: Task }) {
  if (task.pullRequests.length === 0) return null
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <SectionHeading as="h3">Pull requests</SectionHeading>
      <ul className="flex flex-col gap-1.5">
        {[...task.pullRequests].reverse().map((pr) => {
          const { label, icon: Icon, variant } = STATE[pr.state]
          return (
            <li key={`${pr.repo}#${pr.number}`} className="flex items-center gap-2 text-sm">
              <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <a href={pr.url} target="_blank" rel="noreferrer" className="min-w-0 hover:underline [overflow-wrap:anywhere]">
                {pr.title} <span className="text-muted-foreground">{pr.repo}#{pr.number}</span>
              </a>
              <Badge variant={variant} className="ml-auto">
                {label}
              </Badge>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
