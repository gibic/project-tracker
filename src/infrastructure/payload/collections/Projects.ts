import type { CollectionConfig } from 'payload'

import { parseRepo, PROJECT_COLORS, PROJECT_STATUSES } from '@/domain/projects/project'
import { ValidationError } from '@/domain/shared/errors'
import { authenticated, ownedByUser } from '../access'
import { ownerField } from '../fields/owner'

export const Projects: CollectionConfig = {
  slug: 'projects',
  access: {
    create: authenticated,
    read: ownedByUser,
    update: ownedByUser,
    delete: ownedByUser,
  },
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'status', 'updatedAt'],
    group: 'Workspace',
  },
  fields: [
    { name: 'name', type: 'text', required: true, maxLength: 80 },
    // Same limits as `validateProjectInput`: a longer value saved here would make every later update fail.
    { name: 'description', type: 'textarea', maxLength: 2000 },
    {
      name: 'repo',
      type: 'text',
      maxLength: 200,
      validate: (value: unknown) => {
        try {
          parseRepo(value)
          return true
        } catch (error) {
          if (error instanceof ValidationError) return error.message
          throw error
        }
      },
      admin: { description: 'Code repository for this project, as owner/name or a URL. Included in task briefs.' },
    },
    {
      name: 'color',
      type: 'select',
      required: true,
      defaultValue: 'slate',
      options: PROJECT_COLORS.map((value) => ({ label: value, value })),
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      index: true,
      options: PROJECT_STATUSES.map((value) => ({ label: value, value })),
      admin: { position: 'sidebar' },
    },
    {
      name: 'tasks',
      type: 'join',
      collection: 'tasks',
      on: 'project',
      admin: { defaultColumns: ['title', 'status', 'priority', 'dueDate'] },
    },
    ownerField,
  ],
  timestamps: true,
}
