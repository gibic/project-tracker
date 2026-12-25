import type { Metadata } from 'next'
import Link from 'next/link'

import type { DashboardTask } from '@/application/dashboard/getDashboard'

import { getDashboard } from '@/application/dashboard/getDashboard'
import { NoteListItem } from '@/features/notes/components/NoteListItem'
import { projectDotClass } from '@/features/projects/colors'
import { PercentDone, StatusBar, StatusLegend } from '@/features/projects/StatusBar'
import { formatDueDate, formatDueDay } from '@/features/shared/format'
import { metaLabelClass, SectionHeading } from '@/features/shared/headings'
import { PageHeader } from '@/features/shared/PageHeader'
import { getAppContext } from '@/features/shared/server'
import { PriorityBadge } from '@/features/tasks/components/PriorityBadge'
import { taskHref } from '@/features/tasks/taskHref'
import { cn } from '@/utilities/ui'

export const metadata: Metadata = { title: 'Dashboard' }

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'danger' | 'attention' }) {
  const on = value > 0
  return (
    <div className="flex flex-col gap-1.5 border-l pb-5 pl-5 first:border-l-0 first:pl-0 max-lg:nth-3:border-l-0 max-lg:nth-3:pl-0">
      <p className={metaLabelClass}>{label}</p>
      <p
        className={cn(
          'font-display text-6xl font-extrabold leading-none tracking-[-0.045em] tabular-nums',
          tone === 'danger' && on && 'text-destructive-foreground',
        )}
      >
        {tone === 'attention' && on ? (
          <span className="-ml-2 bg-highlight px-2 text-highlight-foreground">{value}</span>
        ) : (
          value
        )}
      </p>
    </div>
  )
}

/** A titled block with a heavy rule on top, the dashboard's unit instead of a card. */
function Section({
  title,
  count,
  children,
  className,
}: {
  title: string
  count?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section className={cn('flex min-w-0 flex-col', className)}>
      <header className="flex items-baseline justify-between gap-2 border-t-2 border-foreground pt-3 pb-2">
        <SectionHeading>{title}</SectionHeading>
        {count !== undefined && <span className="font-mono text-sm tabular-nums text-muted-foreground">{count}</span>}
      </header>
      {children}
    </section>
  )
}

function TaskSection({
  title,
  tasks,
  empty,
  tone,
  dateBlocks = false,
}: {
  title: string
  tasks: DashboardTask[]
  empty: string
  tone?: 'danger'
  /** Shows the due date as a day block in front of each row. */
  dateBlocks?: boolean
}) {
  return (
    <Section title={title} count={tasks.length}>
      {tasks.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col">
          {tasks.map((task) => (
            <li key={task.id}>
              <TaskRow task={task} tone={tone} dateBlock={dateBlocks} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function TaskRow({ task, tone, dateBlock }: { task: DashboardTask; tone?: 'danger'; dateBlock: boolean }) {
  const due = task.dueDate ? formatDueDay(task.dueDate) : null
  return (
    <Link
      href={taskHref(task.projectId, task.id, task.status)}
      className="flex items-center gap-3.5 border-t py-3 hover:bg-accent/60"
    >
      {dateBlock && due && task.dueDate && (
        <span
          aria-hidden
          title={formatDueDate(task.dueDate)}
          className={cn(
            'flex size-12 shrink-0 flex-col items-center justify-center rounded-sm border bg-card',
            tone === 'danger' ? 'border-destructive-foreground text-destructive-foreground' : 'border-foreground',
          )}
        >
          <span className="font-display text-xl font-extrabold leading-none">{due.day}</span>
          {/* Overdue dates can be weeks old, so they show the month; the next 7 days show the weekday. */}
          <span className="font-mono text-[9px] uppercase tracking-[0.08em]">
            {tone === 'danger' ? due.month : due.weekday}
          </span>
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-[15px] leading-snug font-semibold [overflow-wrap:anywhere]">{task.title}</span>
        {dateBlock && task.dueDate && <span className="sr-only">Due {formatDueDate(task.dueDate)}</span>}
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className={cn('size-2 shrink-0', projectDotClass[task.projectColor])} />
          <span className="truncate">{task.projectName}</span>
          <PriorityBadge priority={task.priority} />
        </span>
      </span>
      {!dateBlock && task.dueDate && (
        <span className="shrink-0 self-start pt-0.5 font-mono text-xs text-muted-foreground">
          {formatDueDate(task.dueDate)}
        </span>
      )}
    </Link>
  )
}

export default async function DashboardPage() {
  const ctx = await getAppContext()
  const { projects, overdue, dueSoon, inProgress, inReview, recentNotes, totals } = await getDashboard(ctx)
  const now = ctx.clock.now()
  const timeZone = ctx.clock.timeZone
  const today = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone }).format(now)
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone }).format(now)

  return (
    <>
      <PageHeader
        size="hero"
        title={
          // The page's heading reads "Dashboard · Friday 25 December": the small line is part of it.
          <span className="flex flex-col gap-3">
            <span className={metaLabelClass}>Dashboard · {weekday}</span>
            <span>{today}</span>
          </span>
        }
      />

      <div className="mb-10 grid grid-cols-2 gap-y-4 border-b lg:grid-cols-4">
        <Stat label="Overdue" value={overdue.length} tone="danger" />
        <Stat label="Needs review" value={inReview.length} tone="attention" />
        <Stat label="Open tasks" value={totals.openTasks} />
        <Stat label="Done, last 7 days" value={totals.doneThisWeek} />
      </div>

      <div className="mb-10 grid grid-cols-1 gap-x-10 gap-y-8 sm:grid-cols-2 xl:grid-cols-4">
        <TaskSection title="Overdue" tasks={overdue} empty="Nothing overdue." tone="danger" dateBlocks />
        <TaskSection title="Due in the next 7 days" tasks={dueSoon} empty="Nothing due soon." dateBlocks />
        <TaskSection title="In progress" tasks={inProgress} empty="Nothing in progress." />
        <TaskSection title="Needs review" tasks={inReview} empty="Nothing waiting for review." />
      </div>

      <div className="flex flex-wrap gap-10">
        <Section title="Projects" count={`${projects.length} active`} className="flex-[2_1_560px]">
          {projects.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">
              No active projects. <Link href="/projects" className="underline">Create one</Link>.
            </p>
          ) : (
            <>
              <StatusLegend className="pb-2" />
              <ul className="flex flex-col">
                {projects.map((project) => (
                  <li key={project.id}>
                    <Link
                      href={`/projects/${project.id}`}
                      className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)_auto] items-center gap-5 border-t py-4 hover:bg-accent/60"
                    >
                      <span className="flex min-w-0 items-center gap-2.5 font-semibold">
                        <span aria-hidden className={cn('size-3 shrink-0', projectDotClass[project.color])} />
                        <span className="truncate">{project.name}</span>
                      </span>
                      <StatusBar progress={project.progress} />
                      <PercentDone percent={project.progress.percent} className="text-3xl" />
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        <Section title="Recent notes" count={`${totals.notes} in all`} className="flex-[1_1_300px]">
          {recentNotes.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">
              No notes yet. <Link href="/notes/new" className="underline">Write one</Link>.
            </p>
          ) : (
            <ul className="divide-y border-t [&_a]:px-0">
              {recentNotes.map((note) => (
                <NoteListItem key={note.id} note={note} />
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  )
}
