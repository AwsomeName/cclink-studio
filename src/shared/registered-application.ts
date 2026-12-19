/** An in-memory browser location. Never resolve it via DNS or restore it as a normal site. */
export const registeredSitePattern = /^https:\/\/studio-local-[a-f0-9]{32}\.invalid\//
export function isRegisteredSite(url?: string | null) {
  return !!url && registeredSitePattern.test(url)
}
export type RegisteredApplication = {
  name: string
  source: string
  version: string
  revision: string
  stage: 'review' | 'verified' | 'connected'
  location?: string
}
