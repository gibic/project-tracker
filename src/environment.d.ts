declare global {
  namespace NodeJS {
    interface ProcessEnv {
      PAYLOAD_SECRET: string
      DATABASE_URL: string
      NEXT_PUBLIC_SERVER_URL: string
      VERCEL_PROJECT_PRODUCTION_URL: string
      /** 'true' lets MCP agents mark tasks done. Unset: they stop at review. */
      MCP_ALLOW_DONE?: string
      /** 'true' lets MCP agents delete projects, tasks and notes. Unset: no delete tools. */
      MCP_ALLOW_DELETE?: string
      /** Shared secret of the GitHub webhook at /webhooks/github. Unset: the endpoint answers 404. */
      GITHUB_WEBHOOK_SECRET?: string
      /** Email of the tracker user whose tasks the GitHub webhook updates. */
      GITHUB_WEBHOOK_USER_EMAIL?: string
    }
  }
}

// If this file has no import/export statements (i.e. is a script)
// convert it into a module by adding an empty export statement.
export {}
