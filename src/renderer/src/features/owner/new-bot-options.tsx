import React from 'react'
import { OWNER_LEVELS, OWNER_LEVEL_LABELS, type OwnerLevel } from '@shared/owner/profile'

export const LEVEL_NOTES: Record<OwnerLevel, string> = {
  full: 'Studio 自动模式下，执行会话可在约定范围内自动写入和删除。脚本需经验证的系统沙箱才能免确认；主聊天和其他模式逐次确认。',
  delegate: '代批尚未开放，当前逐项询问用户。',
  edits: '只读按 Studio 模式处理，写入逐次确认。',
  ask: '每个需要权限的动作都问你。',
}

export function NewBotOptions() {
  return (
    <optgroup label="新建 Bot · 选择权限级别">
      {OWNER_LEVELS.map((level) => (
        <option key={level} value={'new:' + level}>
          ＋ 新建 Bot · {OWNER_LEVEL_LABELS[level]}
          {level === 'full'
            ? '（默认；仅自动模式的交办执行会话可在已验证沙箱中自动运行脚本）'
            : level === 'delegate'
              ? '（代批尚未开放）'
              : ''}
        </option>
      ))}
    </optgroup>
  )
}
export const creationLevel = (value: string) =>
  OWNER_LEVELS.find((level) => value === 'new:' + level)
