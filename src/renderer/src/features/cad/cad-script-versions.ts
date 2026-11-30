import {
  CAD_SCRIPT_FOLDER,
  cadScriptRevision,
  cadScriptVersionLabel,
  type CadScriptRevision,
} from '@shared/cad/cad-script'

const UUID = '[\\da-f]{8}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{4}-[\\da-f]{12}'
const VERSION_PATH = new RegExp(`^(.*/${CAD_SCRIPT_FOLDER})/(${UUID})(?:/model\\.stl)?$`, 'i')
const MAX_CHAIN = 50

export interface CadScriptVersionRef {
  /** `<workspace>/产品造型` */
  versionsDir: string
  id: string
}

export interface CadScriptVersion extends CadScriptRevision {
  label: string
  folder: string
  previewPath: string
}

/** Matches a cad_run_script version folder or its `model.stl` preview. */
export function parseCadScriptVersionPath(path: string): CadScriptVersionRef | null {
  const match = VERSION_PATH.exec(path.replaceAll('\\', '/'))
  return match ? { versionsDir: match[1], id: match[2].toLowerCase() } : null
}

function decode(result: { content: string; encoding: 'utf-8' | 'base64' }): string {
  if (result.encoding === 'utf-8') return result.content
  const bytes = Uint8Array.from(atob(result.content), (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

// Versions are immutable once published, so a resolved revision never goes stale.
const cache = new Map<string, Promise<CadScriptVersion | null>>()

export function loadCadScriptVersion(ref: CadScriptVersionRef): Promise<CadScriptVersion | null> {
  const folder = `${ref.versionsDir}/${ref.id}`
  let pending = cache.get(folder)
  if (!pending) {
    pending = window.cclinkStudio.fs
      .readFile(`${folder}/revision.json`)
      .then((result) => {
        const parsed = cadScriptRevision.safeParse(JSON.parse(decode(result)))
        if (!parsed.success || parsed.data.id !== ref.id) return null
        return {
          ...parsed.data,
          label: cadScriptVersionLabel(parsed.data),
          folder,
          previewPath: `${folder}/model.stl`,
        }
      })
      .catch(() => null)
    cache.set(folder, pending)
    // A missing or unreadable folder may appear later (e.g. while it is being published).
    void pending.then((version) => {
      if (!version) cache.delete(folder)
    })
  }
  return pending
}

/** The version and its ancestors, oldest first. Stops at the first unreadable parent. */
export async function loadCadScriptVersionChain(
  ref: CadScriptVersionRef,
): Promise<CadScriptVersion[]> {
  const chain: CadScriptVersion[] = []
  let next: string | null = ref.id
  while (next && chain.length < MAX_CHAIN) {
    const version = await loadCadScriptVersion({ versionsDir: ref.versionsDir, id: next })
    if (!version || chain.some((item) => item.id === version.id)) break
    chain.unshift(version)
    next = version.parentId
  }
  return chain
}

export function resetCadScriptVersionCacheForTests(): void {
  cache.clear()
}
