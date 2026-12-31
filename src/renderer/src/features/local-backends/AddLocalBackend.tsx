import { useState, useEffect } from 'react'
import { type BackendDetection, type LocalBackendDraft } from '@shared/local-backends'
import { request } from './local-backend-store'
import { LocalBackendSettings } from './LocalBackendSettings'
import { openHosting } from '../personal-app/hosting-navigation'
const manual: LocalBackendDraft = {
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
  const [choice, choose] = useState(0)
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
  const selected = drafts?.[choice]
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
          {drafts ? (
            <>
              <select
                aria-label="识别结果"
                value={selected ? choice : -1}
                onChange={(e) => choose(Number(e.target.value))}
              >
                {drafts.map(({ draft: d }, i) => (
                  <option value={i} key={i}>
                    {d.name} · {d.start.cwd} · {d.start.script?.name}
                  </option>
                ))}
                <option value={-1}>手动填写</option>
              </select>
              {selected && <p className="local-note">{selected.sources.join('　/　')}</p>}
              <LocalBackendSettings
                key={choice}
                root={root}
                initial={selected?.draft ?? manual}
                keys={selected?.keys}
                ports={selected?.ports}
              />
            </>
          ) : (
            <p>正在读取项目配置…</p>
          )}
        </fieldset>
      </main>
    </div>
  )
}
