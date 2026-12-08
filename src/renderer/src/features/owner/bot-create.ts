import type { WorkspaceHome } from '@shared/owner/affair'
import {
  OWNER_COLORS,
  type OwnerProfile,
  type OwnerLevel,
  type OwnerProfileInput,
} from '@shared/owner/profile'
import { useOwnerProfiles } from './owner-profiles-store'

// 新建 Bot is one click (2026-12-05): it gets a name and an avatar right away, both changeable
// later on its board. Bots are unlimited and none is built in (ADR 0038).

const NAMES = ['小研', '小文', '小禾', '小舟', '小星', '小安', '小橙', '小山', '小溪', '小鹿']
const COLORS = OWNER_COLORS.filter((c) => c !== 'gray')

/** A name nobody uses yet, with a matching avatar; falls back to “Bot 2”, “Bot 3”, …. */
export function nextBotIdentity(
  existing: Pick<OwnerProfile, 'name'>[],
): Pick<OwnerProfileInput, 'name' | 'avatar'> {
  const used = new Set(existing.map((p) => p.name))
  let name = NAMES.find((n) => !used.has(n))
  if (!name) {
    let n = 1
    while (used.has('Bot ' + n)) n++
    name = 'Bot ' + n
  }
  const glyph = name.startsWith('小') ? name.slice(1, 2) : name.replace(/^Bot /, '').slice(0, 2)
  return { name, avatar: { glyph, color: COLORS[existing.length % COLORS.length] } }
}

/** Shown when a Bot cannot be created because 我的空间 is not set up yet. */
export const NEEDS_MY_SPACE = '新建 Bot 前要先设置「我的空间」：Bot 和它的交办记录都保存在那里。'

/** Creates a Bot immediately with a generated name and avatar. Errors read as plain sentences. */
export async function createBotNow(
  claimHome?: WorkspaceHome,
  level: OwnerLevel = 'full',
): Promise<OwnerProfile> {
  try {
    const store = useOwnerProfiles.getState()
    if (!store.loaded) await store.load()
    return await useOwnerProfiles.getState().create(
      {
        ...nextBotIdentity(useOwnerProfiles.getState().items),
        roleRef: null,
        duty: '',
        level,
      },
      claimHome,
    )
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).replace(
      /^Error invoking remote method '[^']+':\s*(Error:\s*)?/i,
      '',
    )
    throw new Error(message.includes('请先设置个人空间目录') ? NEEDS_MY_SPACE : message)
  }
}
