import type { Metadata } from 'next'
import { ChevronRightIcon } from 'lucide-react'
import Link from 'next/link'

import type { ProjectWithProgress } from '@/application/projects/useCases'

import { listProjects } from '@/application/projects/useCases'
import { Card } from '@/components/ui/card'
import { projectDotClass } from '@/features/projects/colors'
import { NewProjectButton } from '@/features/projects/NewProjectButton'
import { PercentDone, StatusBar } from '@/features/projects/StatusBar'
import { PageHeader } from '@/features/shared/PageHeader'
import { getAppContext } from '@/features/shared/server'
import { cn } from '@/utilities/ui'

export const metadata: Metadata = { title: 'Projects' }

function ProjectGrid({ projects }: { projects: ProjectWithProgress[] }) {
  return (
    <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
      {projects.map((project, index) => (
        <li key={project.id}>
          <Link
            href={`/projects/${project.id}`}
            className={cn(
              'flex h-full flex-col gap-3.5 rounded-sm border border-t-[3px] border-t-foreground bg-card p-5 transition-colors hover:border-foreground/40',
              project.status === 'archived' && 'opacity-60',
            )}
          >
            <span className="flex items-center justify-between">
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {String(index + 1).padStart(2, '0')}
              </span>
              <span aria-hidden className={cn('size-3.5', projectDotClass[project.color])} />
            </span>
            <h2 className="font-display text-[28px] leading-none font-extrabold tracking-[-0.03em] [overflow-wrap:anywhere]">
              {project.name}
            </h2>
            <p className="line-clamp-2 flex-1 text-sm text-muted-foreground">
              {project.description || 'No description.'}
            </p>
            <span className="flex items-end justify-between gap-4">
              <StatusBar progress={project.progress} className="min-w-0 flex-1" />
              <PercentDone percent={project.progress.percent} className="text-3xl" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

export default async function ProjectsPage() {
  const projects = await listProjects(await getAppContext(), { includeArchived: true })
  const active = projects.filter((p) => p.status === 'active')
  const archived = projects.filter((p) => p.status === 'archived')

  return (
    <>
      <PageHeader
        eyebrow={`${active.length} active · ${archived.length} archived`}
        title="Projects"
        actions={<NewProjectButton />}
      />

      {active.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          {projects.length === 0 ? 'No projects yet. Create one to start tracking tasks.' : 'No active projects.'}
        </Card>
      ) : (
        <ProjectGrid projects={active} />
      )}

      {archived.length > 0 && (
        <details className="group/archived mt-10">
          <summary className="mb-4 flex w-fit cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-4 transition-transform group-open/archived:rotate-90" />
            Archived <span className="tabular-nums">({archived.length})</span>
          </summary>
          <ProjectGrid projects={archived} />
        </details>
      )}
    </>
  )
}
