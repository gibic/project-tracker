'use client'

import { cn } from '@/utilities/ui'
import { XIcon } from 'lucide-react'
import * as React from 'react'

export interface DialogProps {
  open: boolean
  /**
   * The user asked to close (Esc, a backdrop click or ×). The dialog closes only when `open` turns
   * false, so a parent can keep it open, e.g. to ask before discarding unsaved edits.
   */
  onClose: () => void
  title: string
  children: React.ReactNode
  className?: string
}

/** Modal built on the native <dialog> element (focus trap by the browser; `open` decides when it closes). */
const Dialog: React.FC<DialogProps> = ({ open, onClose, title, children, className }) => {
  const ref = React.useRef<HTMLDialogElement>(null)
  // Bumped when the browser closed the dialog on its own, so the effect reopens it if still `open`.
  const [closedByBrowser, setClosedByBrowser] = React.useState(0)

  React.useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open, closedByBrowser])

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        // Esc: let the parent decide instead of closing right away.
        event.preventDefault()
        onClose()
      }}
      onClose={() => {
        // The browser may close it anyway: a second Esc with no click or typing in between fires a
        // `cancel` that cannot be prevented. Ask the parent; if it keeps `open`, the effect reopens it.
        if (!open) return
        onClose()
        setClosedByBrowser((n) => n + 1)
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose()
      }}
      className={cn(
        'm-auto w-[calc(100%-2rem)] max-w-lg rounded-lg border bg-background p-0 text-foreground shadow-lg backdrop:bg-black/50',
        className,
      )}
    >
      {open && (
        <div className="p-4 sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <h2 className="text-lg font-semibold">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-m-2 rounded-sm p-2 opacity-70 transition-opacity hover:opacity-100"
            >
              <XIcon className="size-4" />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  )
}

export { Dialog }
