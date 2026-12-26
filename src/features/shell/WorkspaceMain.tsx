'use client'

import type { ReactNode } from 'react'

import { useUIStore } from './uiStore'

/** The page content. Inert while the mobile navigation drawer covers it, so focus stays in the drawer. */
export function WorkspaceMain({ children }: { children: ReactNode }) {
  const navOpen = useUIStore((s) => s.navOpen)
  return (
    <main inert={navOpen} className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-8">
      {children}
    </main>
  )
}
