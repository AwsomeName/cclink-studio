import {
  ownerSlotKind,
  type OwnerRuntimeKind,
  type OwnerSlotId,
} from '@shared/ipc/owner-preferences'

const LOCAL_TITLE: Record<OwnerRuntimeKind, string> = {
  'claude-code': 'Claude Code · Studio 内置',
  codex: 'Codex · 本机',
  agy: 'Antigravity（agy）· 本机',
}
/** How a Bot slot reads in settings and the affair detail (ADR 0043). */
export function slotTitle(slot: OwnerSlotId) {
  const kind = ownerSlotKind(slot)
  return kind ? LOCAL_TITLE[kind] : slot + '（暂不可用）'
}
