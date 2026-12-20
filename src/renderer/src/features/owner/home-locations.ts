import { useOwnerProfiles } from './owner-profiles-store'
import { useEffect, useState } from 'react'
import type { HomeLocation } from '@shared/owner/affair'

// Where each Bot's project is now (ADR 0048). An affair needs no such check: its home is the
// project its folder is in, as the main process read it (ADR 0053).

/** Empty and disabled Bots also have homes. Resolve these independently of their affairs. */
export function useProfileLocations() {
  return useProfileLocationStatus().locations
}
export function useProfileLocationStatus() {
  const [requestId, setRequestId] = useState(0)
  const [error, setError] = useState('')
  const profiles = useOwnerProfiles((s) => s.items)
  const [locations, setLocations] = useState<Record<string, HomeLocation>>({})
  useEffect(() => {
    if (!profiles.length) return
    let generation = 0
    const refresh = async () => {
      const request = ++generation
      try {
        const map = await window.cclinkStudio.ownerProfiles.locateHomes()
        if (request === generation) {
          setLocations(map)
          setError('')
        }
      } catch (e) {
        if (request === generation) {
          setLocations({})
          setError(String(e))
        }
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
    }
  }, [profiles, requestId])
  return { locations, error, retry: () => setRequestId((id) => id + 1) }
}
