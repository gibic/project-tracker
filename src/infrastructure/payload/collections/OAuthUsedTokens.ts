import type { CollectionConfig } from 'payload'

/**
 * Authorization codes and refresh tokens that were already exchanged, kept as hashes so that a second
 * use is recognized and revokes the grant (see `exchangeToken`). Written and pruned only by
 * `PayloadOAuthRepository.rotateTokens` (raw SQL); deleted with their grant (OAuthGrants beforeDelete).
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
    { name: 'grant', type: 'relationship', relationTo: 'oauth-grants', required: true, index: true },
    { name: 'kind', type: 'select', required: true, options: ['code', 'refresh'] },
    { name: 'tokenHash', type: 'text', required: true, unique: true, index: true },
    { name: 'expiresAt', type: 'date', required: true },
  ],
  timestamps: true,
}
