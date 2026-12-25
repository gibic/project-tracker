import { cn } from '@/utilities/ui'
import { type VariantProps, cva } from 'class-variance-authority'
import * as React from 'react'

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-wide whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        outline: 'text-foreground',
        highlight: 'border-foreground bg-highlight text-highlight-foreground',
        destructive: 'border-transparent bg-error/30 text-foreground',
        warning: 'border-transparent bg-warning/40 text-foreground',
        success: 'border-transparent bg-success/40 text-foreground',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
)

export interface BadgeProps extends React.ComponentProps<'span'>, VariantProps<typeof badgeVariants> {}

const Badge: React.FC<BadgeProps> = ({ className, variant, ...props }) => (
  <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
)

export { Badge, badgeVariants }
