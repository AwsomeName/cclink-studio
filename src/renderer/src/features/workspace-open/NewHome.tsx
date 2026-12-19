import { useEffect, useRef, useState } from 'react'
import { studioHomeFile } from '@shared/studio-home'
import { useFsStore } from '../../stores/fs-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useHomeRefresh } from './home-refresh'
import { homeErrorReason } from './home-error'
import { parseStudioHome } from './studio-home-document'

export function NewHome({
  root,
  name,
  reload,
}: {
  root: string
  name: string
  reload: () => Promise<void>
}) {
  const [draft, setDraft] = useState<string>()
  const { setDrafting } = useHomeRefresh()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'generate' | 'save'>()
  const request = useRef<string | undefined>(undefined)
  const editing = draft !== undefined || busy === 'generate'
  useEffect(() => {
    setDrafting?.(editing)
    return () => setDrafting?.(false)
  }, [editing, setDrafting])
  function cancel() {
    if (request.current)
      void window.cclinkStudio.workspaceState.cancelBrief(request.current).catch(() => {})
    request.current = undefined
  }
  useEffect(() => () => cancel(), [])
  async function generate() {
    if (request.current) return
    const id = crypto.randomUUID()
    request.current = id
    setBusy('generate')
    setError('')
    try {
      const result = await window.cclinkStudio.workspaceState.homeFile(root, {
        action: 'draft',
        id,
      })
      if (result.status === 'draft' && request.current === id) setDraft(result.text)
    } catch (e) {
      if (request.current === id)
        setError('生成失败：' + homeErrorReason(e) + '。也可以用模板创建。')
    } finally {
      if (request.current === id) {
        request.current = undefined
        setBusy(undefined)
      }
    }
  }
  async function save() {
    if (!draft || busy) return
    const parsed = parseStudioHome(draft)
    if (parsed.warnings.length) {
      setError(parsed.warnings.join('；'))
      return
    }
    setBusy('save')
    setError('')
    const generation = useWorkspaceStore.getState().generation
    try {
      await window.cclinkStudio.workspaceState.homeFile(root, { action: 'create', text: draft })
      setDraft(undefined)
      if (useWorkspaceStore.getState().generation === generation)
        void useFsStore.getState().refreshWorkspace()
    } catch (e) {
      setError('未能创建首页：' + homeErrorReason(e) + '。已有文件不会被覆盖。')
    } finally {
      setBusy(undefined)
      await reload()
    }
  }
  return (
    <section className="studio-home-create">
      <strong>{draft !== undefined ? '预览并编辑首页草稿' : '用项目文件管理首页'}</strong>
      {draft === undefined ? (
        <p>
          根目录还没有 {studioHomeFile}
          。生成时会将经过筛选的目录、文档、日志和近期提交摘要交给自动任务模型，可能消耗额度。确认后才创建文件。
        </p>
      ) : (
        <>
          <p>
            保存到项目根目录的 {studioHomeFile}，可随 Git 提交。请核对内容和排期，勿写入私密信息。
          </p>
          <textarea
            aria-label="首页草稿"
            spellCheck={false}
            rows={15}
            disabled={!!busy}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              setError('')
            }}
          />
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div>
        {busy === 'generate' ? (
          <>
            <span role="status">正在生成首页…</span>
            <button
              onClick={() => {
                cancel()
                setBusy(undefined)
              }}
            >
              取消生成
            </button>
          </>
        ) : draft !== undefined ? (
          <>
            <button disabled={!!busy || !draft.trim()} onClick={() => void save()}>
              确认创建首页
            </button>
            <button
              disabled={!!busy}
              onClick={() => {
                setDraft(undefined)
                setError('')
              }}
            >
              放弃草稿
            </button>
          </>
        ) : (
          <>
            <button onClick={() => void generate()}>AI 生成首页</button>
            <button
              onClick={() => {
                setError('')
                setDraft(
                  '# ' +
                    name +
                    '\n\n在这里写项目简介。\n\n## 开发计划\n\n### 待排期 · 第一阶段 · 当前\n\n- 填写要完成的工作\n\n**验收** 写下如何核对结果。\n\n## 项目待办\n\n## 常用资料\n\n## 项目约定\n\n## 快捷入口\n',
                )
              }}
            >
              用模板创建
            </button>
          </>
        )}
      </div>
    </section>
  )
}
