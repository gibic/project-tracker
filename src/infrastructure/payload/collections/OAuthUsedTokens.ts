import type { PostgresAdapterArgs } from '@payloadcms/db-postgres'
import type { CollectionConfig } from 'payload'

import { index, integer } from '@payloadcms/db-postgres/drizzle/pg-core'

type PostgresSchemaHook = NonNullable<PostgresAdapterArgs['afterSchemaInit']>[number]

/**
 * Authorization codes and refresh tokens that were already exchanged, kept as hashes so that a second
 * use is recognized and revokes the grant (see `exchangeToken`). Written, read and pruned only through
 * raw SQL in `PayloadOAuthRepository`. The `grant_id` column is not a Payload field: Payload's
 * relationship foreign keys are ON DELETE SET NULL, so it is declared in `oauthUsedTokensSchemaHook`.
 */
export const OAuthUsedTokens: CollectionConfig = {
  slug: 'oauth-used-tokens',
  access: {
    create: () => false,
    read: () => false,
    update: () => false,
    delete: () => false,
  },
  admin: { hidden: true },
  fields: [
    { name: 'kind', type: 'select', required: true, options: ['code', 'refresh'] },
    { name: 'tokenHash', type: 'text', required: true, unique: true, index: true },
    { name: 'expiresAt', type: 'date', required: true, index: true },
  ],
  timestamps: true,
}

/**
 * Deleting a grant deletes its used tokens in Postgres itself (ON DELETE CASCADE), so every way of
 * deleting a grant works: the admin, a client delete, expiry, reuse revocation, and older deployments
 * that know nothing of this table. It also runs under the grant's row lock, so a token rotation can
 * never insert a row between the two deletes. Declared here (not only in a migration) so dev `push`
 * mode keeps it.
 */
export const oauthUsedTokensSchemaHook: PostgresSchemaHook = ({ extendTable, schema }) => {
  const grants = schema.tables.oauth_grants
  extendTable({
    table: schema.tables.oauth_used_tokens,
    columns: {
      grantId: integer('grant_id')
        .notNull()
        .references(() => grants.id, { onDelete: 'cascade' }),
    },
    extraConfig: (t) => ({ oauth_used_tokens_grant_id_idx: index('oauth_used_tokens_grant_id_idx').on(t.grantId) }),
  })
  return schema
}
