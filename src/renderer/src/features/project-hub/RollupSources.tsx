import { useEffect, useState } from 'react'
import { handoffLabels } from '@shared/agent-handoff'
import { localSlots } from '@shared/runtime-order'
import type { RollupSettings } from '@shared/project-rollup'
import { resolveMarkdownImageSource } from '../markdown/markdown-image-source'
import { loadMarkdownImageBlob } from '../markdown/markdown-image-clipboard'
import { RollupStatusStrip } from './RollupStatusStrip'
import type { Rollup } from './use-project-rollup'
function receiptText(value?: string) {
  if (!value) return '回执缺失'
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return '回执损坏'
  }
}
function Asset({ path, refPath }: { path: string; refPath: string }) {
  const [url, show] = useState('')
  const [large, expand] = useState(false)
  useEffect(() => {
    const file = resolveMarkdownImageSource(refPath, path)
    if (!file) return
    let live = true,
      object = ''
    void loadMarkdownImageBlob(file)
      .then((blob) => {
        if (live) {
          object = URL.createObjectURL(blob)
          show(object)
        }
      })
      .catch(() => {})
    return () => {
      live = false
      if (object) URL.revokeObjectURL(object)
    }
  }, [path, refPath])
  return url ? (
    <button onClick={() => expand(!large)}>
      <img style={{ maxWidth: large ? '100%' : 146 }} src={url} alt={refPath} />
    </button>
  ) : (
    <code>{refPath}</code>
  )
}
export function RollupSources({
  rollup: r,
  focus,
  jump,
  returnToDocument,
  openSettings,
}: {
  returnToDocument: () => void
  openSettings: () => void
  rollup: Rollup
  focus: string
  jump: (title: string) => void
}) {
  const [id, select] = useState(focus)
  const v = r.view
  const strip = (
    <RollupStatusStrip
      rollup={r}
      compact
      openSettings={openSettings}
      returnToDocument={returnToDocument}
    />
  )
  if (!v) return r.error ? strip : <p>正在读取汇总状态…</p>
  async function start(projectId?: string) {
    const started = projectId ? await r.start('late', [projectId]) : await r.start('incremental')
    if (started) returnToDocument()
  }
  const { settings, state } = v
  const branches = state.run?.branches ?? []
  const current = branches.find((b) => b.projectId === id) ?? branches[0]
  const archive = { pending: '待归档', archived: '已归档 main', 'not-applicable': '不适用' }[
    state.archive
  ]
  return (
    <div className="ru-sources">
      {strip}
      <div className="ru-tabs">
        输入范围 · 底稿、生成规则与项目汇报
        <button
          className="ru-primary"
          disabled={r.busy || !!v.candidate}
          onClick={() => {
            void start()
          }}
        >
          立即增量整理
        </button>
      </div>
      <div className="ru-settings">
        <section>
          <b>本机每日自动汇总</b>
          <label>
            <input
              type="checkbox"
              role="switch"
              checked={settings.autoEnabled}
              disabled={r.busy}
              onChange={(e) => r.save({ autoEnabled: e.target.checked })}
            />
            {settings.autoEnabled ? '已开启 · 01:00' : '默认关闭'}
          </label>
          <small>
            仅在主力 Mac 开启。错过 01:00 时，开机或开启开关约 30 秒后补跑，最多等待汇报 15 分钟。
          </small>
        </section>
        <section>
          <b>整理引擎（纯文本）</b>
          <select
            aria-label="整理引擎"
            value={settings.preferredEngine}
            disabled={r.busy}
            onChange={(e) =>
              r.save({ preferredEngine: e.target.value as RollupSettings['preferredEngine'] })
            }
          >
            <option value="follow">跟随全局顺序</option>
            {localSlots.map((slot) => (
              <option key={slot} value={slot}>
                优先：{handoffLabels[slot]}
              </option>
            ))}
          </select>
          <small>
            {v.order.map((x) => handoffLabels[x]).join(' → ')}
            。不可用时顺延，失败后切换一次。OpenCode 不支持汇总。
          </small>
        </section>
        <section>
          <b>Hub 分支归档 · {archive}</b>
          <small>
            {state.snapshotAt ? '快照 ' + new Date(state.snapshotAt).toLocaleString() : '尚无快照'}
            。本机目录无需推送，远端归档失败时可继续整理。
          </small>
          {state.archive === 'pending' && (
            <button disabled={r.busy} onClick={r.archive}>
              重新归档到 main
            </button>
          )}
        </section>
      </div>
      <div className="ru-evidence">
        <aside>
          {branches.map((b) => (
            <button
              key={b.projectId}
              aria-pressed={b === current}
              onClick={() => select(b.projectId)}
            >
              <b>{b.projectId}</b>
              <small>
                {b.result === 'rejected'
                  ? '已拒收'
                  : b.synthesisFailed
                    ? '整理失败'
                    : state.late.includes(b.projectId)
                      ? '晚到待补录'
                      : '已接收'}{' '}
                · report/{b.projectId}
              </small>
            </button>
          ))}
        </aside>
        {current ? (
          <article>
            <h3>
              {current.projectId} · {current.reportDate}
            </h3>
            {current.reason && <p>{current.reason}</p>}
            {current.summary && <p>{current.summary}</p>}
            <code>reports/{current.projectId}/latest.json</code>
            <pre>{receiptText(current.receipt)}</pre>
            {current.images?.map((p) => r.path && <Asset key={p} path={r.path} refPath={p} />)}
            {current.target && (
              <div>
                正文定位 · {current.target}{' '}
                <button onClick={() => jump('report/' + current.projectId)}>在正文中定位 ›</button>
              </div>
            )}
            {state.late.includes(current.projectId) && (
              <button disabled={r.busy || !!v.candidate} onClick={() => start(current.projectId)}>
                手动补录进今日文档
              </button>
            )}
          </article>
        ) : (
          <p>尚无分支记录。运行增量整理后可在这里查看汇报依据。</p>
        )}
      </div>
    </div>
  )
}
