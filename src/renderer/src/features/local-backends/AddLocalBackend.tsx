import { useState, useEffect, type ComponentProps } from 'react'
import { type BackendDetection, type LocalBackendDraft } from '@shared/local-backends'
import { request } from './local-backend-store'
import { LocalBackendSettings } from './LocalBackendSettings'
import { openHosting } from '../personal-app/hosting-navigation'
export const manual: LocalBackendDraft = {
  name: '',
  environment: 'staging',
  autoStart: false,
  runtime: 'node',
  runMode: 'project',
  open: { mode: 'isolated', path: '/' },
  envFiles: [],
  dataDirs: [],
  start: { executable: '', args: [], env: {}, cwd: '.' },
}
export function AddLocalBackend({ root }: { root: string }) {
  const [drafts, set] = useState<BackendDetection[]>()
  const [notice, show] = useState('')
  useEffect(() => {
    let live = true
    void request(root, { action: 'detect' })
      .then(({ drafts, notice }) => {
        if (live) {
          set(drafts)
          show(notice ?? '')
        }
      })
      .catch((e) => {
        if (live) {
          set([])
          show(e.message)
        }
      })
    return () => {
      live = false
    }
  }, [root])
  return (
    <div className="studio-cloud local-host">
      <header>
        <button onClick={() => openHosting(root, { platform: 'add' })}>‹ 选择类型</button>
        <h2>添加本地服务</h2>
        <small>2 核对配置　 /　3 保存</small>
      </header>
      <main>
        <fieldset>
          <h2>Agent 源码识别 · 配置草稿</h2>
          <p>只读分析当前项目，未执行项目脚本。请核对命令和来源。</p>
          {notice && <p role="alert">{notice}</p>}
          {drafts ? <BackendDraftPicker root={root} drafts={drafts} /> : <p>正在读取项目配置…</p>}
        </fieldset>
      </main>
    </div>
  )
}

export function BackendDraftPicker({
  root,
  drafts,
  source,
  preferFrontend,
  onRegistered,
}: Pick<ComponentProps<typeof LocalBackendSettings>, 'root' | 'source' | 'onRegistered'> & {
  drafts: BackendDetection[]
  preferFrontend?: boolean
}) {
  const preferred = drafts.findIndex((d) =>
    preferFrontend
      ? d.kind === 'frontend'
      : d.draft.start.cwd === '.' && d.draft.start.script?.name === 'start',
  )
  const [choice, choose] = useState(Math.max(0, preferred))
  const selected = drafts[choice]
  const fallback = source
    ? {
        ...manual,
        name: source.path.split('/').at(-1)?.slice(0, 60) ?? '',
        start: {
          ...manual.start,
          executable: source.node ?? drafts[0]?.draft.start.executable ?? '',
        },
      }
    : manual
  return (
    <>
      {!!drafts.length && (
        <select
          aria-label="识别结果"
          value={selected ? choice : -1}
          onChange={(e) => choose(Number(e.target.value))}
        >
          {drafts.map(({ draft: d, kind }, i) => (
            <option value={i} key={i}>
              {source && i === preferred ? '推荐 · ' : ''}
              {d.name} · {d.start.cwd} · {d.start.script?.name}
              {kind === 'frontend' ? ' · Vite 前端' : kind === 'backend' ? ' · Node 后端' : ''}
            </option>
          ))}
          <option value={-1}>手动填写</option>
        </select>
      )}
      {selected && <p className="local-note">{selected.sources.join('　/　')}</p>}
      {source && selected?.frontendBuild && selected.draft.start.script?.name === 'start' && (
        <p>已发现 frontend/dist。若下方命令同时提供页面和接口，只需登记这一项服务。</p>
      )}
      <LocalBackendSettings
        key={choice}
        root={root}
        source={source}
        initial={selected?.draft ?? fallback}
        keys={selected?.keys}
        ports={selected?.ports}
        onRegistered={onRegistered}
      />
    </>
  )
}
