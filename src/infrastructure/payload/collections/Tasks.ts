import type { CollectionConfig, Where } from 'payload'

import { CHECKLIST_TEXT_MAX } from '@/domain/tasks/checklist'
import { MAX_BLOCKERS } from '@/domain/tasks/dependencies'
import { MAX_PULL_REQUESTS, PULL_REQUEST_STATES } from '@/domain/tasks/pullRequests'
import { TASK_RECURRENCES, TASK_RECURRENCE_LABELS } from '@/domain/tasks/recurrence'
import { TASK_PRIORITIES, TASK_STATUSES, TASK_STATUS_LABELS } from '@/domain/tasks/task'
import { authenticated, ownedByUser } from '../access'
import { ownerField } from '../fields/owner'

/*
 * Business rules (completedAt, ordering, recurrence, archived projects) live in the application layer.
 * Edits made in the admin panel bypass them, so treat the admin as a raw data editor.
 */
export const Tasks: CollectionConfig = {
  slug: 'tasks',
  access: {
    create: authenticated,
    read: ownedByUser,
    update: ownedByUser,
    delete: ownedByUser,
  },
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'project', 'status', 'priority', 'dueDate'],
    group: 'Workspace',
  },
  // Board queries read one column of one project: by position (board order, `maxPosition`)
  // or by newest completion (the done column's limit). Done history makes these columns large.
  indexes: [{ fields: ['project', 'status', 'position'] }, { fields: ['project', 'status', 'completedAt'] }],
  fields: [
    { name: 'title', type: 'text', required: true, maxLength: 200 },
    // Same limits as `validateTaskInput`: a longer value saved here would make every later update fail.
    { name: 'description', type: 'textarea', maxLength: 5000 },
    {
      name: 'acceptanceCriteria',
      type: 'textarea',
      maxLength: 5000,
      admin: { description: 'What "done" means for this task (markdown). Agents check their work against it.' },
    },
    {
      name: 'project',
      type: 'relationship',
      relationTo: 'projects',
      required: true,
      index: true,
      filterOptions: ({ user }) => (user ? { owner: { equals: user.id } } : false),
    },
    {
      type: 'row',
      fields: [
        {
          name: 'status',
          type: 'select',
          required: true,
          defaultValue: 'todo',
          index: true,
          options: TASK_STATUSES.map((value) => ({ label: TASK_STATUS_LABELS[value], value })),
        },
        {
          name: 'priority',
          type: 'select',
          required: true,
          defaultValue: 'medium',
          options: TASK_PRIORITIES.map((value) => ({ label: value, value })),
        },
        { name: 'dueDate', type: 'date', index: true },
      ],
    },
    {
      name: 'recurrence',
      type: 'select',
      options: TASK_RECURRENCES.map((value) => ({ label: TASK_RECURRENCE_LABELS[value], value })),
      admin: { description: 'Completing the task in the workspace creates the next occurrence.' },
    },
    {
      name: 'checklist',
      type: 'array',
      labels: { singular: 'Item', plural: 'Checklist' },
      admin: { initCollapsed: true },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'done', type: 'checkbox', defaultValue: false },
            { name: 'text', type: 'text', required: true, maxLength: CHECKLIST_TEXT_MAX },
            {
              name: 'position',
              type: 'number',
              required: true,
              defaultValue: 0,
              admin: { description: 'Order in the checklist; the workspace keeps it up to date.' },
            },
          ],
        },
      ],
    },
    {
      name: 'pullRequests',
      type: 'array',
      labels: { singular: 'Pull request', plural: 'Pull requests' },
      maxRows: MAX_PULL_REQUESTS,
      admin: { initCollapsed: true, description: 'Linked by the GitHub webhook from tracker-task:<id> references.' },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'repo', type: 'text', required: true, maxLength: 200 },
            { name: 'number', type: 'number', required: true, min: 1 },
            {
              name: 'state',
              type: 'select',
              required: true,
              defaultValue: 'open',
              options: PULL_REQUEST_STATES.map((value) => ({ label: value, value })),
            },
          ],
        },
        { name: 'title', type: 'text', required: true, maxLength: 300 },
        { name: 'url', type: 'text', required: true, maxLength: 500 },
      ],
    },
    {
      // Only this side is stored; "blocks" is read from the other end (`listBlockerLinks`).
      name: 'blockedBy',
      type: 'relationship',
      relationTo: 'tasks',
      hasMany: true,
      maxRows: MAX_BLOCKERS,
      admin: {
        description: 'Tasks that must be done before this one. Edits here skip the loop check of the workspace.',
      },
      filterOptions: ({ user, id }) => {
        if (!user) return false
        const and: Where[] = [{ owner: { equals: user.id } }]
        if (id) and.push({ id: { not_equals: id } })
        return { and }
      },
    },
    { name: 'position', type: 'number', required: true, defaultValue: 0, admin: { position: 'sidebar' } },
    { name: 'completedAt', type: 'date', admin: { position: 'sidebar', readOnly: true } },
    ownerField,
  ],
  timestamps: true,
}
