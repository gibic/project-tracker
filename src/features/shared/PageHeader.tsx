import React from 'react'

import { cn } from '@/utilities/ui'
import { metaLabelClass } from './headings'

export function PageHeader({
  title,
  eyebrow,
  description,
  actions,
  size = 'default',
}: {
  title: React.ReactNode
  /** Small mono line above the title, e.g. "Dashboard · Friday". */
  eyebrow?: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  /** `hero` is the dashboard's oversized date. */
  size?: 'default' | 'hero'
}) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b-2 border-foreground pb-5">
      <div className="flex min-w-0 flex-col gap-2">
        {eyebrow && <p className={metaLabelClass}>{eyebrow}</p>}
        <h1
          className={cn(
            'font-display font-extrabold tracking-[-0.04em] [overflow-wrap:anywhere]',
            size === 'hero'
              ? 'text-5xl leading-[0.88] sm:text-7xl lg:text-8xl'
              : 'text-4xl leading-[0.95] sm:text-5xl',
          )}
        >
          {title}
        </h1>
        {description && <div className="text-sm text-muted-foreground">{description}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}
