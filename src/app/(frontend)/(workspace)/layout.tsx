import React from 'react'

import { CommandPalette } from '@/features/search/CommandPalette'
import { getAppContext, requireUser } from '@/features/shared/server'
import { Sidebar } from '@/features/shell/Sidebar'
import { WorkspaceMain } from '@/features/shell/WorkspaceMain'

export const dynamic = 'force-dynamic'

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser()
  // Not awaited: the sidebar (and the palette's "new task in" actions) stream the project list
  // so the page shell renders immediately.
  // Only names and colors are shown, so no tasks or progress are loaded here.
  const projects = getAppContext()
    .then((ctx) => ctx.projects.list({ status: 'active' }))
    .then((list) => list.map(({ id, name, color }) => ({ id, name, color })))

  return (
    <div className="md:flex">
      <Sidebar projects={projects} userLabel={user.name || user.email} />
      <WorkspaceMain>{children}</WorkspaceMain>
      <CommandPalette projects={projects} />
    </div>
  )
}
