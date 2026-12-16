'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { PROJECT_COLORS, type Project, type ProjectColor } from '@/domain/projects/project'
import { cn } from '@/utilities/ui'
import { callAction } from '../shared/callAction'
import { onFormSubmit } from '../shared/formSubmit'
import { createProjectAction, updateProjectAction } from './actions'
import { projectDotClass } from './colors'

/** Create form when `project` is missing, edit form otherwise. */
export function ProjectForm({ project, onDone }: { project?: Project; onDone?: () => void }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [color, setColor] = useState<ProjectColor>(project?.color ?? 'sky')
  // The project as the form showed it when it opened.
  const [opened] = useState(project)

  const submit = (formData: FormData) => {
    const values = {
      name: formData.get('name'),
      description: formData.get('description'),
      repo: formData.get('repo'),
      color,
    }
    // An edit sends only changed fields: the others would write stale values over changes saved meanwhile.
    const input = opened
      ? Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== opened[key as keyof typeof values]))
      : values
    startTransition(async () => {
      const result = await callAction(opened ? updateProjectAction(opened.id, input) : createProjectAction(input))
      if (!result.ok) return setError(result.error)
      setError(null)
      onDone?.()
      if (!project) router.push(`/projects/${result.data.id}`)
    })
  }

  return (
    <form onSubmit={onFormSubmit(submit)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="project-name">Name</Label>
        <Input id="project-name" name="name" defaultValue={project?.name} required maxLength={80} autoFocus />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="project-description">Description</Label>
        <Textarea id="project-description" name="description" defaultValue={project?.description} rows={3} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="project-repo">Repository</Label>
        <Input
          id="project-repo"
          name="repo"
          defaultValue={project?.repo}
          maxLength={200}
          placeholder="owner/name or https://…"
          aria-describedby="project-repo-hint"
        />
        <p id="project-repo-hint" className="text-xs text-muted-foreground">
          Optional. Agents get it in every task brief for this project.
        </p>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Color</legend>
        <div className="flex gap-2">
          {PROJECT_COLORS.map((value) => (
            <button
              key={value}
              type="button"
              aria-label={value}
              aria-pressed={color === value}
              onClick={() => setColor(value)}
              className={cn(
                'size-6 rounded-full ring-offset-2 ring-offset-background transition',
                projectDotClass[value],
                color === value && 'ring-2 ring-foreground',
              )}
            />
          ))}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={pending}>
          {project ? 'Save' : 'Create project'}
        </Button>
      </div>
    </form>
  )
}
