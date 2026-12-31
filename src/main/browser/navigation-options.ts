export const AGENT_NAVIGATION_TIMEOUT_MS = 30_000

export interface BrowserNavigateOptions {
  signal?: AbortSignal
  timeoutMs: number
}
