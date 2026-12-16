import React from 'react'
import { OWNER_LEVELS, OWNER_LEVEL_LABELS, type OwnerLevel } from '@shared/owner/profile'

export const LEVEL_NOTES: Record<OwnerLevel, string> = {
  full: '像你自己的终端一样：命令和项目内写入不再逐次确认，可联网、可用你的工具链，单条命令最长 10 分钟。付款、验证码、对外发布等仍需你处理。',
  delegate: '读取通常直接放行，写入由独立 AI 审核。按风险确认或每次确认时遵循全局确认要求。',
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
              ? '（独立 AI 审核）'
              : ''}
        </option>
      ))}
    </optgroup>
  )
}
export const creationLevel = (value: string) =>
  OWNER_LEVELS.find((level) => value === 'new:' + level)
