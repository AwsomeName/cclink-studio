import React, { useState } from 'react'
import type { BotDiffSnapshot } from '@shared/bot-supervisor/bot-supervisor-types'
import { useSupervisor } from './use-bot-supervisor'

export function BotWorktreeDiffReview() {
  const { api, request, run, busy, doc } = useSupervisor()
  const [diff, set] = useState<BotDiffSnapshot & { patch: string }>()
  return (
    <section className="bot-card">
      <header>
        <strong>隔离工作树 · 待审阅</strong>
        <button disabled={busy} onClick={() => void run(() => api.diff(request), '', set)}>
          审阅 Diff
        </button>
      </header>
      {diff && (
        <>
          <p>
            门禁退出码 ·{' '}
            {diff.exitCodes?.length
              ? diff.exitCodes.join(', ')
              : doc?.verify_commands.length
                ? '旧版记录未保存退出码'
                : '未配置命令'}
          </p>
          {diff.files.map((f) => (
            <p key={f.path}>
              {f.path} +{f.added} −{f.removed}
            </p>
          ))}
          <pre aria-label="完整 Diff">{diff.patch}</pre>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              void run(() => api.merge({ ...request, revision: diff.revision }), '已合入主工作区')
            }
          >
            确认合入主工作区
          </button>
        </>
      )}
    </section>
  )
}
