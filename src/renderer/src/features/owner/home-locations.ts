import { useOwnerProfiles } from './owner-profiles-store'
import { useEffect, useState } from 'react'
import type { HomeLocation } from '@shared/owner/affair'

// Where each Bot's project is now (ADR 0048). An affair needs no such check: its home is the
// project its folder is in, as the main process read it (ADR 0051).

/** Empty and disabled Bots also have homes. Resolve these independently of their affairs. */
export function useProfileLocations() {
  const profiles = useOwnerProfiles((s) => s.items)
  const [locations, setLocations] = useState<Record<string, HomeLocation>>({})
  useEffect(() => {
    if (!profiles.length) return
    let generation = 0
    const refresh = async () => {
      const request = ++generation
      const map = await window.cclinkStudio.ownerProfiles.locateHomes().catch(() => ({}))
      if (request === generation) setLocations(map)
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
    }
  }, [profiles])
  return locations
}
