import type { Metadata } from 'next'

import { getNoteEditorOptions } from '@/application/notes/useCases'
import { NoteEditor } from '@/features/notes/components/NoteEditor'
import { PageHeader } from '@/features/shared/PageHeader'
import { getAppContext } from '@/features/shared/server'

export const metadata: Metadata = { title: 'New note' }

type Props = { searchParams: Promise<{ title?: string; projectId?: string; taskId?: string }> }

export default async function NewNotePage({ searchParams }: Props) {
  const { title, projectId, taskId } = await searchParams
  const { projects, tasks } = await getNoteEditorOptions(await getAppContext())

  return (
    <>
      <PageHeader title="New note" />
      {/* Next.js keeps the page mounted when only the query changes; `key` starts the other note afresh. */}
      <NoteEditor
        key={JSON.stringify([title, projectId, taskId])}
        projects={projects}
        tasks={tasks}
        defaults={{
          title,
          projectIds: projectId ? [projectId] : [],
          taskIds: taskId ? [taskId] : [],
        }}
      />
    </>
  )
}
