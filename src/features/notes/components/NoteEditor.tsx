'use client'

import dynamic from 'next/dynamic'
import { useRef, useState, useTransition } from 'react'

import type { Note } from '@/domain/notes/note'
import type { Project } from '@/domain/projects/project'
import type { ID } from '@/domain/shared/types'
import type { TaskSummary } from '@/domain/tasks/task'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/utilities/ui'
import { callAction } from '../../shared/callAction'
import { onFormSubmit } from '../../shared/formSubmit'
import { useUnsavedChangesGuard } from '../../shared/useUnsavedChangesGuard'
import { previewNoteAction, saveNoteAction } from '../actions'
import { hasDraftChanges, isFieldEdited, type NoteDraft } from '../noteForm'
import { NoteHtml } from './NoteHtml'

// CodeMirror is only needed on this screen and only in the browser: keep it out of every other bundle.
const MarkdownEditor = dynamic(() => import('../editor/MarkdownEditor').then((m) => m.MarkdownEditor), {
  ssr: false,
  loading: () => <Skeleton className="min-h-96 w-full" aria-hidden />,
})

export interface NoteEditorProps {
  note?: Note
  projects: Project[]
  tasks: TaskSummary[]
  defaults?: { title?: string; projectIds?: ID[]; taskIds?: ID[] }
}

export function NoteEditor({ note, projects, tasks, defaults = {} }: NoteEditorProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const tagsRef = useRef<HTMLInputElement>(null)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<{ message: string; field?: string } | null>(null)
  const [body, setBody] = useState(note?.body ?? '')
  const [tab, setTab] = useState<'write' | 'preview'>('write')
  const [previewHtml, setPreviewHtml] = useState('')
  const [projectIds, setProjectIds] = useState<ID[]>(note?.projectIds ?? defaults.projectIds ?? [])
  const [taskIds, setTaskIds] = useState<ID[]>(note?.taskIds ?? defaults.taskIds ?? [])

  // What the editor opened with; leaving asks first when the user changed any of it.
  const [opened] = useState<NoteDraft>({ body, projectIds, taskIds })
  useUnsavedChangesGuard(
    () =>
      hasDraftChanges(opened, { body, projectIds, taskIds }) ||
      [titleRef.current, tagsRef.current].some((field) => field !== null && isFieldEdited(field)),
    'Discard your unsaved changes to this note?',
  )

  const toggle = (list: ID[], id: ID, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id))

  const showPreview = () => {
    setTab('preview')
    startTransition(async () => {
      const result = await callAction(previewNoteAction(body))
      setPreviewHtml(result.ok ? result.data : `<p>${result.error}</p>`)
    })
  }

  const submit = (formData: FormData) => {
    startTransition(async () => {
      const result = await callAction(
        saveNoteAction(note?.id ?? null, {
          title: formData.get('title'),
          body,
          tags: formData.get('tags'),
          projectIds,
          taskIds,
        }),
      )
      // Success redirects; only failures come back.
      if (!result.ok) setError({ message: result.error, field: result.field })
    })
  }

  // An archived project that is only here for one of its tasks is not offered as a new link. One that was
  // linked when the editor opened stays listed after unchecking, so that can be undone.
  const projectOptions = projects.filter((p) => p.status === 'active' || opened.projectIds.includes(p.id))
  const tasksByProject = projects
    .map((project) => ({ project, tasks: tasks.filter((t) => t.projectId === project.id) }))
    .filter((group) => group.tasks.length > 0)

  return (
    <form ref={formRef} onSubmit={onFormSubmit(submit)} className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="note-title">Title</Label>
          <Input
            ref={titleRef}
            id="note-title"
            name="title"
            defaultValue={note?.title ?? defaults.title}
            required
            maxLength={200}
            aria-invalid={error?.field === 'title' || undefined}
            className="text-lg font-medium"
          />
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <Label id="note-body-label">Content</Label>
            <div className="flex gap-1 text-sm" role="tablist">
              {(['write', 'preview'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => (value === 'preview' ? showPreview() : setTab('write'))}
                  className={cn(
                    'rounded-md px-2 py-0.5 capitalize',
                    tab === value ? 'bg-accent font-medium' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
          <MarkdownEditor
            initialValue={body}
            onChange={setBody}
            onSubmit={() => !pending && formRef.current?.requestSubmit()}
            labelledBy="note-body-label"
            placeholder={'Markdown supported. Link other notes with [[Note title]].'}
            hidden={tab !== 'write'}
          />
          {tab === 'preview' && (
            <div className="min-h-96 rounded-md border px-4 py-3">
              {previewHtml ? <NoteHtml html={previewHtml} /> : <p className="text-sm text-muted-foreground">Rendering…</p>}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Headings, lists, checklists, quotes, links, **bold**, _italic_, `code`. Type [[ to link a note. Shortcuts: Ctrl/⌘+B bold, I italic, E code, Ctrl/⌘+Enter save.
          </p>
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-col gap-2">
          <Label htmlFor="note-tags">Tags</Label>
          <Input ref={tagsRef} id="note-tags" name="tags" defaultValue={note?.tags.join(', ')} placeholder="research, ideas" />
          <p className="text-xs text-muted-foreground">Comma separated.</p>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Projects</legend>
          {projectOptions.length === 0 && <p className="text-xs text-muted-foreground">No active projects.</p>}
          {projectOptions.map((project) => (
            <label key={project.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={projectIds.includes(project.id)}
                onCheckedChange={(on) => setProjectIds((ids) => toggle(ids, project.id, on === true))}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {project.name}
                {project.status === 'archived' && <span className="text-muted-foreground"> (archived)</span>}
              </span>
            </label>
          ))}
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium">Tasks</legend>
          {tasksByProject.length === 0 && <p className="text-xs text-muted-foreground">No open tasks.</p>}
          {tasksByProject.map(({ project, tasks }) => (
            <div key={project.id} className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {project.name}
                {project.status === 'archived' && ' (archived)'}
              </span>
              {tasks.map((task) => (
                <label key={task.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={taskIds.includes(task.id)}
                    onCheckedChange={(on) => setTaskIds((ids) => toggle(ids, task.id, on === true))}
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{task.title}</span>
                </label>
              ))}
            </div>
          ))}
        </fieldset>

        {error && (
          <p role="alert" className="text-sm text-destructive-foreground">
            {error.message}
          </p>
        )}
        <Button type="submit" disabled={pending}>
          {note ? 'Save note' : 'Create note'}
        </Button>
      </div>
    </form>
  )
}
