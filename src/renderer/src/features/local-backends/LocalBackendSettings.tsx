import { useEffect, useState } from 'react'
import {
  localRuntimes,
  type LocalBackendDraft as Draft,
  type BackendItem,
} from '@shared/local-backends'
import { openHosting } from '../personal-app/hosting-navigation'
import { environment } from '../cloud-services/AddService'
import { request, refresh } from './local-backend-store'
export function AutoStart({
  value,
  onChange,
}: {
  value: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <>
      <label className="local-toggle">
        <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
        打开项目时自动启动
      </label>
      <small>仅对信任的项目开启。git pull 带来的新代码会在下次启动时运行。</small>
    </>
  )
}
export function LocalBackendSettings({
  root,
  initial,
  item,
  keys,
  ports,
  remove,
  source,
  onRegistered,
}: {
  root: string
  initial: Draft
  item?: BackendItem
  keys?: string[]
  ports?: number[]
  remove?: () => void
  source?: { token: string; path: string; node?: string }
  onRegistered?: (id: string, items: BackendItem[]) => void
}) {
  const [draft, set] = useState(initial)
  const [preview, show] = useState<{ fingerprint: string; command: string }>()
  const [notice, message] = useState('')
  const [saving, busy] = useState(false)
  const { start, open } = draft
  const patch = (data: Partial<Draft>) => {
    set({ ...draft, ...data })
    show(undefined)
    message('')
  }
  const id = item?.id,
    revision = item?.revision
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      void request(
        root,
        source
          ? {
              action: 'sourceConfig',
              token: source.token,
              config: { action: 'configure', draft, preview: true },
            }
          : { action: 'configure', draft, id, revision, preview: true },
      )
        .then((r) => {
          if (live) show(r.preview)
        })
        .catch((e) => {
          if (live) message(e.message)
        })
    }, 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [root, draft, id, revision, source])
  async function save() {
    if (!preview || saving) return
    busy(true)
    try {
      const r = await request(
        root,
        source
          ? {
              action: 'sourceConfig',
              token: source.token,
              config: { action: 'configure', draft, acceptFingerprint: preview.fingerprint },
            }
          : {
              action: 'configure',
              draft,
              id,
              revision,
              acceptFingerprint: preview.fingerprint,
            },
      )
      await refresh(root)
      if (onRegistered && r.savedId) onRegistered(r.savedId, r.items)
      else if (!item)
        openHosting(root, { platform: 'local-service', id: r.savedId ?? r.items.at(-1)?.id })
      else message(r.notice ?? '已保存')
    } catch (e) {
      message((e as Error).message)
    } finally {
      busy(false)
    }
  }
  const command = (
    <section>
      <strong>随项目运行 · 启动命令</strong>
      <pre>{preview?.command ?? '请核对配置'}</pre>
      <small>
        目录　{source?.path ?? item?.project.path ?? root}/{start.cwd}
      </small>
    </section>
  )
  return (
    <>
      {source && command}
      {source && (
        <p className="local-note">
          {!draft.port && '未确定监听端口，请填写程序实际使用的端口。'}
          这里的端口仅用于检测和打开页面。程序支持 PORT 时，可在「启动环境」设置相同的 PORT。Vite
          请核对启动脚本或配置中的端口。
        </p>
      )}
      <div className="local-fields">
        <label>
          服务名称
          <input
            maxLength={60}
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <label>
          环境
          <select
            value={draft.environment}
            onChange={(e) => patch({ environment: e.target.value as Draft['environment'] })}
          >
            {Object.entries(environment).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Node 绝对路径
          <input
            value={start.executable}
            onChange={(e) => patch({ start: { ...start, executable: e.target.value } })}
          />
        </label>
        <label>
          工作目录 · 相对项目
          <input
            value={start.cwd}
            onChange={(e) => patch({ start: { ...start, cwd: e.target.value } })}
          />
        </label>
        <label>
          启动方式
          <select
            value={start.script?.manager ?? 'node'}
            onChange={(e) =>
              patch({
                start: {
                  ...start,
                  script:
                    e.target.value === 'node'
                      ? undefined
                      : {
                          manager: e.target.value as 'npm' | 'pnpm' | 'yarn',
                          name: start.script?.name ?? 'start',
                        },
                },
              })
            }
          >
            <option value="node">Node 直接启动</option>
            {['npm', 'pnpm', 'yarn'].map((k) => (
              <option key={k} value={k}>
                {k} 脚本 · 简单命令直启
              </option>
            ))}
          </select>
        </label>
        {start.script ? (
          <label>
            脚本名称
            <input
              value={start.script.name}
              onChange={(e) =>
                patch({ start: { ...start, script: { ...start.script!, name: e.target.value } } })
              }
            />
          </label>
        ) : (
          <label>
            入口及参数 · 每行一项
            <textarea
              value={start.args.join('\n')}
              onChange={(e) => patch({ start: { ...start, args: e.target.value.split('\n') } })}
            />
          </label>
        )}
        <label>
          监听端口
          <input
            type="number"
            list="local-ports"
            min={1024}
            max={65535}
            value={draft.port ?? ''}
            onChange={(e) => patch({ port: Number(e.target.value) || undefined })}
          />
          <datalist id="local-ports">
            {ports?.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </datalist>
        </label>
        <label>
          健康检查路径
          <input
            placeholder="/health（可选）"
            value={draft.health?.path ?? ''}
            onChange={(e) =>
              patch({ health: e.target.value ? { path: e.target.value } : undefined })
            }
          />
        </label>
        <label>
          打开方式
          <select
            value={open.mode}
            onChange={(e) =>
              patch({ open: { ...open, mode: e.target.value as 'normal' | 'isolated' } })
            }
          >
            <option value="isolated">隔离页（默认）</option>
            <option value="normal">普通页</option>
          </select>
        </label>
        <label>
          页面路径
          <input
            value={open.path}
            onChange={(e) => patch({ open: { ...open, path: e.target.value } })}
          />
        </label>
      </div>
      <details>
        <summary>启动环境 · PORT、HOST、NODE_ENV</summary>
        <div className="local-fields">
          {(['PORT', 'HOST', 'NODE_ENV'] as const).map((k) => (
            <label key={k}>
              {k}
              <input
                value={start.env[k] ?? ''}
                onChange={(e) => {
                  const env = { ...start.env }
                  if (e.target.value) env[k] = e.target.value
                  else delete env[k]
                  patch({ start: { ...start, env } })
                }}
              />
            </label>
          ))}
        </div>
      </details>
      <p>隔离页不支持 WebSocket，且只连接 127.0.0.1。开发服务的热更新请用普通页。</p>
      <AutoStart value={draft.autoStart} onChange={(autoStart) => patch({ autoStart })} />
      {!source && command}
      {notice && <div role="alert">{notice}</div>}
      <button className="primary" disabled={saving || !preview} onClick={() => void save()}>
        {item ? '保存配置' : '保存（暂不启动）'}
      </button>
      <section>
        <h3>配置与安全边界</h3>
        Node.js　
        {Object.keys(localRuntimes)
          .slice(1)
          .map((k) => (
            <button disabled key={k}>
              {k} · 二期
            </button>
          ))}
        <dl>
          <dt>数据目录</dt>
          <dd>{draft.dataDirs.join('、') || '未取得'}</dd>
          <dt>环境文件</dt>
          <dd>{draft.envFiles.join('、') || '未取得'}</dd>
          <dt>环境变量键名</dt>
          <dd>{keys?.join('、') || '未取得'}</dd>
        </dl>
        <small>只显示键名，不修改项目文件。请在项目中自行准备依赖和构建产物。</small>
        {remove && (
          <p>
            <button onClick={remove}>移除托管</button>
            　先停止服务并清除托管记录和日志，不删除项目文件。
          </p>
        )}
      </section>
    </>
  )
}
