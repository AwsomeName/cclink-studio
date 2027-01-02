import { useState } from 'react'
import type { FrontendInput } from '@shared/ipc/project-frontends'
import { useFsStore } from '../../stores/fs-store'
import { loopbackHint, type useFrontendRows } from './frontend-rows'
export type PageDraft = {
  mode: 'create' | 'html' | 'url'
  name: string
  value: string
  id?: string
  template: boolean
}
export const blankDraft = (mode: PageDraft['mode']): PageDraft => ({
  mode,
  name: '',
  value: '',
  template: true,
})
export function PageForm({
  initial,
  model,
  close,
}: {
  initial: PageDraft
  model: ReturnType<typeof useFrontendRows>
  close: () => void
}) {
  const [form, edit] = useState(initial)
  const remote = model.root.kind === 'remote'
  const { busy, data, error } = model.pages
  // Background list changes must not silently advance the draft's base revision.
  const [revision, setRevision] = useState(data?.revision)
  async function refresh() {
    const latest = await model.pages.refresh()
    if (latest) setRevision(latest.revision)
  }
  const canSave = !busy && data && !data.writeReason && revision !== undefined
  async function request(input: Exclude<FrontendInput, { action: 'scan' }>) {
    const result = await model.pages.request(input, close)
    if (!result || remote) return
    close()
    if (input.action === 'create' || input.action === 'register') {
      if (input.action === 'create') void useFsStore.getState().refreshWorkspace()
      await model.launch(result.entries[result.entries.length - 1])
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!canSave) return
        if (form.mode === 'create')
          return void request({
            action: 'create',
            revision,
            path: form.value,
            template: form.template,
          })
        const entry =
          form.mode === 'url'
            ? { kind: 'url' as const, url: form.value, name: form.name }
            : { kind: 'html' as const, path: form.value, name: form.name || undefined }
        void request(
          form.id
            ? { action: 'update', id: form.id, revision, entry }
            : { action: 'register', revision, entry },
        )
      }}
    >
      <input
        required
        autoFocus={!form.id}
        readOnly={!!form.id && form.mode === 'html'}
        aria-label="页面地址"
        placeholder={
          form.mode === 'url' ? 'http://localhost:5173' : '项目相对路径，如 web/demo.html'
        }
        value={form.value}
        onChange={(e) => edit({ ...form, value: e.target.value })}
      />
      {form.mode === 'create' ? (
        <select
          aria-label="初始内容"
          value={form.template ? 'template' : 'blank'}
          onChange={(e) => edit({ ...form, template: e.target.value === 'template' })}
        >
          <option value="template">基础模板</option>
          <option value="blank">空白页面</option>
        </select>
      ) : (
        <input
          autoFocus={!!form.id}
          required={form.mode === 'url'}
          aria-label="页面名称"
          placeholder="页面名称"
          value={form.name}
          onChange={(e) => edit({ ...form, name: e.target.value })}
        />
      )}
      {form.mode === 'url' && <p>完整地址将写入项目清单，请勿包含令牌。</p>}
      {remote && (
        <p>保存时将通过远端会话修改清单。{form.mode === 'url' && loopbackHint(form.value)}</p>
      )}
      {data?.writeReason && <p>{data.writeReason}</p>}
      <div className="hosting-actions">
        <button disabled={!canSave} type="submit">
          {form.mode === 'create' ? '创建并预览' : '保存登记'}
        </button>
        {(error || !data || data.writeReason || revision === undefined) && (
          <button type="button" disabled={busy} onClick={() => void refresh()}>
            刷新清单并保留输入
          </button>
        )}
        <button type="button" onClick={() => close()}>
          取消
        </button>
      </div>
    </form>
  )
}
