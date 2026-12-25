import type { Metadata } from 'next'
import { NotebookPenIcon, PlusIcon } from 'lucide-react'
import Link from 'next/link'
import { cache, Suspense } from 'react'

import { getProjectBoard } from '@/application/projects/useCases'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { projectDotClass } from '@/features/projects/colors'
import { PercentDone, StatusBar } from '@/features/projects/StatusBar'
import { ProjectActions } from '@/features/projects/ProjectActions'
import { PageHeader } from '@/features/shared/PageHeader'
import { SectionHeading } from '@/features/shared/headings'
import { loadOrNotFound } from '@/features/shared/server'
import { BoardStoreProvider } from '@/features/tasks/BoardStoreProvider'
import { OpenTaskFromUrl } from '@/features/tasks/OpenTaskFromUrl'
import { TaskBoard } from '@/features/tasks/components/TaskBoard'
import { cn } from '@/utilities/ui'

type Props = {
  params: Promise<{ id: string }>
  /** `done=all` shows every done task instead of only the newest ones. */
  searchParams: Promise<{ done?: string | string[] }>
}

// Shared by generateMetadata and the page within one request.
const loadBoard = cache((id: string, allDone: boolean) => loadOrNotFound((ctx) => getProjectBoard(ctx, id, { allDone })))

const readArgs = async ({ params, searchParams }: Props) => {
  const [{ id }, { done }] = await Promise.all([params, searchParams])
  return [id, done === 'all'] as const
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { project } = await loadBoard(...(await readArgs(props)))
  return { title: project.name }
}

export default async function ProjectPage(props: Props) {
  const { project, tasks, hiddenDoneCount, notes, notesByTask, dependencies } = await loadBoard(...(await readArgs(props)))
  const readOnly = project.status === 'archived'

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <span aria-hidden className={cn('size-5 shrink-0 sm:size-6', projectDotClass[project.color])} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{project.name}</span>
            {readOnly && <Badge variant="outline">Archived</Badge>}
          </span>
        }
        description={
          <div className="flex flex-col gap-3">
            {project.description && <p className="[overflow-wrap:anywhere]">{project.description}</p>}
            <div className="flex w-full max-w-md items-end gap-4 sm:w-96">
              <StatusBar progress={project.progress} className="min-w-0 flex-1" />
              <PercentDone percent={project.progress.percent} className="text-4xl" />
            </div>
          </div>
        }
        actions={<ProjectActions project={project} />}
      />

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <BoardStoreProvider projectId={project.id} projectColor={project.color} tasks={tasks}>
          <TaskBoard
            readOnly={readOnly}
            notesByTask={notesByTask}
            dependencies={dependencies}
            hiddenDoneCount={hiddenDoneCount}
          />
          <Suspense>
            <OpenTaskFromUrl />
          </Suspense>
        </BoardStoreProvider>

        <aside className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <SectionHeading>Project notes</SectionHeading>
            <Button asChild size="sm" variant="ghost">
              <Link href={`/notes/new?projectId=${project.id}`}>
                <PlusIcon />
                New
              </Link>
            </Button>
          </div>
          {notes.length === 0 ? (
            <p className="text-sm text-muted-foreground">No notes linked to this project.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {notes.map((note) => (
                <li key={note.id}>
                  <Link href={`/notes/${note.id}`} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                    <NotebookPenIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{note.title}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </>
  )
}
