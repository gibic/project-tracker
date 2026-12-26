'use client'

import {
  FolderKanbanIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MenuIcon,
  NotebookPenIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Suspense, use, useEffect, useRef, useSyncExternalStore } from 'react'

import type { Project } from '@/domain/projects/project'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ThemeSelector } from '@/providers/Theme/ThemeSelector'
import { cn } from '@/utilities/ui'
import { logoutAction } from '../auth/actions'
import { projectDotClass } from '../projects/colors'
import { MetaLabel } from '../shared/headings'
import { confirmLeave } from '../shared/unsavedChanges'
import { useUIStore } from './uiStore'

const NAV = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboardIcon },
  { href: '/notes', label: 'Notes', icon: NotebookPenIcon },
  { href: '/projects', label: 'Projects', icon: FolderKanbanIcon },
]

type SidebarProject = Pick<Project, 'id' | 'name' | 'color'>

const isActive = (pathname: string, href: string) =>
  href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`)

/**
 * A project page highlights its own entry in the project list, so the Projects nav item
 * only gets the lighter "ancestor" state there (one highlighted item at a time).
 */
const navState = (pathname: string, href: string): 'active' | 'ancestor' | 'none' => {
  if (!isActive(pathname, href)) return 'none'
  return href === '/projects' && pathname !== href ? 'ancestor' : 'active'
}

const linkClass = (state: 'active' | 'ancestor' | 'none') =>
  cn(
    'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors pointer-coarse:py-2.5',
    state === 'active'
      ? 'bg-highlight font-semibold text-highlight-foreground'
      : state === 'ancestor'
        ? 'font-medium text-sidebar-foreground hover:bg-sidebar-accent'
        : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
  )

function ProjectLinks({ projects, pathname }: { projects: Promise<SidebarProject[]>; pathname: string }) {
  const list = use(projects)
  if (list.length === 0) return <p className="px-2 py-1 text-sm text-muted-foreground">None yet.</p>
  return list.map((project, index) => (
    <Link key={project.id} href={`/projects/${project.id}`} className={linkClass(pathname === `/projects/${project.id}` ? 'active' : 'none')}>
      <span className="w-5 shrink-0 font-mono text-[11px] tabular-nums opacity-70">{String(index + 1).padStart(2, '0')}</span>
      <span aria-hidden className={cn('size-2.5 shrink-0', projectDotClass[project.color])} />
      <span className="truncate">{project.name}</span>
    </Link>
  ))
}

function ProjectLinksSkeleton() {
  return (
    <div className="flex flex-col gap-0.5" aria-hidden>
      {['w-32', 'w-24', 'w-28'].map((width) => (
        <div key={width} className="flex items-center gap-2 px-2 py-1.5">
          <Skeleton className="size-2 rounded-full" />
          <Skeleton className={cn('h-4', width)} />
        </div>
      ))}
    </div>
  )
}

const noSubscribe = () => () => {}

/** "⌘K" on Apple platforms, "Ctrl K" elsewhere. The server render assumes ⌘. */
function PaletteShortcut() {
  const mac = useSyncExternalStore(
    noSubscribe,
    () => /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent),
    () => true,
  )
  return (
    <kbd className="ml-auto rounded pointer-coarse:hidden border bg-background px-1.5 font-sans text-[0.7rem] text-muted-foreground">
      {mac ? '⌘K' : 'Ctrl K'}
    </kbd>
  )
}

export function Sidebar({ projects, userLabel }: { projects: Promise<SidebarProject[]>; userLabel: string }) {
  const pathname = usePathname()
  const navOpen = useUIStore((s) => s.navOpen)
  const setNavOpen = useUIStore((s) => s.setNavOpen)
  const setPaletteOpen = useUIStore((s) => s.setPaletteOpen)
  const drawerRef = useRef<HTMLElement>(null)
  const openButtonRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  // Persisted preferences load after mount to keep SSR and first client render identical.
  useEffect(() => {
    void useUIStore.persist.rehydrate()
  }, [])

  useEffect(() => setNavOpen(false), [pathname, setNavOpen])

  // The open drawer acts as a modal: focus moves in, Esc closes it, and focus goes back on close.
  useEffect(() => {
    if (!navOpen) return
    const drawer = drawerRef.current
    const openButton = openButtonRef.current
    closeButtonRef.current?.focus({ preventScroll: true })

    const onKeyDown = (event: KeyboardEvent) => {
      // Esc belongs to whatever is open on top of the drawer: the command palette, a dialog or a select.
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      setNavOpen(false)
    }
    // From `md` up the sidebar is always visible, and the page must not stay inert behind it.
    const desktop = window.matchMedia('(min-width: 48rem)')
    const onDesktop = () => {
      if (desktop.matches) setNavOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    desktop.addEventListener('change', onDesktop)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      desktop.removeEventListener('change', onDesktop)
      // Leave focus alone when the new page or a dialog has already taken it.
      const active = document.activeElement
      if (!active || active === document.body || drawer?.contains(active)) openButton?.focus({ preventScroll: true })
    }
  }, [navOpen, setNavOpen])

  return (
    <>
      <div inert={navOpen} className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background px-4 md:hidden">
        <Button ref={openButtonRef} variant="ghost" size="icon" aria-label="Open navigation" onClick={() => setNavOpen(true)}>
          <MenuIcon />
        </Button>
        <span className="font-display text-xl font-extrabold tracking-[-0.03em]">Workspace<span className="text-destructive-foreground">.</span></span>
        <Button variant="ghost" size="icon" className="ml-auto" aria-label="Search" onClick={() => setPaletteOpen(true)}>
          <SearchIcon />
        </Button>
      </div>

      {navOpen && (
        <div className="fixed inset-0 z-40 bg-black/40 md:hidden" aria-hidden onClick={() => setNavOpen(false)} />
      )}

      <aside
        ref={drawerRef}
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r bg-sidebar text-sidebar-foreground md:visible md:sticky md:top-0 md:h-screen md:translate-x-0',
          // `invisible` keeps the closed drawer out of the tab order and away from screen readers. It is only
          // transitioned on close (to stay visible while sliding out): on open it must apply at once to take focus.
          navOpen ? 'translate-x-0 transition-[translate]' : 'invisible -translate-x-full transition-[translate,visibility]',
        )}
      >
        <div className="flex h-14 items-center justify-between px-4">
          <Link href="/" className="font-display text-2xl leading-none font-extrabold tracking-[-0.03em]">
            Workspace<span className="text-destructive-foreground">.</span>
          </Link>
          <Button
            ref={closeButtonRef}
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="Close navigation"
            onClick={() => setNavOpen(false)}
          >
            <XIcon />
          </Button>
        </div>

        <div className="px-2 pb-2">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="flex w-full items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <SearchIcon className="size-4" />
            Search…
            <PaletteShortcut />
          </button>
        </div>

        <nav className="flex flex-col gap-0.5 px-2">
          {NAV.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} className={linkClass(navState(pathname, href))}>
              <Icon className="size-4" />
              {label}
            </Link>
          ))}
        </nav>

        <div className="mt-6 min-h-0 flex-1 overflow-y-auto px-2">
          <MetaLabel as="h2" className="px-2 pb-1">Active projects</MetaLabel>
          <Suspense fallback={<ProjectLinksSkeleton />}>
            <ProjectLinks projects={projects} pathname={pathname} />
          </Suspense>
        </div>

        <div className="border-t p-2">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="truncate text-sm text-muted-foreground" title={userLabel}>
              {userLabel}
            </span>
            <ThemeSelector />
          </div>
          <Link href="/admin" prefetch={false} className={linkClass('none')}>
            <SettingsIcon className="size-4" />
            Admin panel
          </Link>
          <form
            action={logoutAction}
            onSubmit={(event) => {
              if (!confirmLeave()) event.preventDefault()
            }}
          >
            <button type="submit" className={cn(linkClass('none'), 'w-full')}>
              <LogOutIcon className="size-4" />
              Sign out
            </button>
          </form>
        </div>
      </aside>
    </>
  )
}
