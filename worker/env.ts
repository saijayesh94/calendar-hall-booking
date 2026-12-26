import { neon } from '@neondatabase/serverless'

export interface Env {
  DATABASE_URL: string
  JWT_SECRET: string
  // Photo storage. Locally in .dev.vars; in production set with `npx wrangler secret put <NAME>`.
  CLOUDINARY_CLOUD_NAME?: string
  CLOUDINARY_API_KEY?: string
  CLOUDINARY_API_SECRET?: string
}

export interface AppEnv {
  Bindings: Env
  Variables: { userId: string; sessionId: string }
}

export const db = (env: Env) => neon(env.DATABASE_URL)
export type Sql = ReturnType<typeof db>

export class HttpError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503,
    message: string,
  ) {
    super(message)
  }
}
