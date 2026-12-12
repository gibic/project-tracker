/*
 * What MCP agents may do. Agents work through the same use cases as the workspace, but two
 * actions are kept for the owner by default: finishing (or reopening) a task and deleting anything.
 * Agents move finished work to `review`; you check it and move it to done in the workspace.
 */

export interface McpPolicy {
  /** Agents may set a task's status to done, or move it out of done. Off: they stop at review; done stays done. */
  allowDone: boolean
  /** Agents may permanently delete projects, tasks and notes. Checklist items stay editable either way. */
  allowDelete: boolean
}

export const RESTRICTED_MCP_POLICY: McpPolicy = { allowDone: false, allowDelete: false }

/** `MCP_ALLOW_DONE=true` / `MCP_ALLOW_DELETE=true` opt back in; anything else keeps the restriction. */
export const mcpPolicyFromEnv = (env: Partial<Record<string, string | undefined>>): McpPolicy => ({
  allowDone: env.MCP_ALLOW_DONE === 'true',
  allowDelete: env.MCP_ALLOW_DELETE === 'true',
})
