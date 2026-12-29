import { useState } from 'react'
import { matchesDataRule } from '@shared/custom-capability/capability-schema'
import {
  runCapabilityAction,
  openCapability,
  selectFile,
  useCapabilities,
  showMode,
} from './custom-capability-store'
import { useCapabilitySlot } from './use-capability-slot'

export function CapabilitySidebar() {
  const { root, selected: id = '', pages, items, canUseAgent } = useCapabilities()
  const page = pages[id]
  const detail = page?.detail
  const [error, setError] = useState('')
  const enabled = page?.view?.sidebar === 'ready'
  const ref = useCapabilitySlot(id, 'sidebar', enabled)
  if (!root) return <p>请先打开项目</p>
  const files =
    page?.files.filter((file) =>
      detail?.data.some((rule) => rule.list && matchesDataRule(rule.path, file.path)),
    ) ?? []
  return (
    <section className="cc-side cc-panel">
      <select
        aria-label="切换能力"
        value={id}
        onChange={(e) => {
          const item = items.find((i) => i.id === e.target.value)
          if (item) openCapability(root, item)
        }}
      >
        {!id && <option value="">选择能力</option>}
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      {(root.kind === 'local' || (canUseAgent && !page.view?.preview)) &&
        detail?.status === 'ready' && (
          <div className="cc-row">
            <strong>{enabled ? '自定义左栏' : '数据文件'}</strong>
            {detail.files.includes('sidebar.html') ? (
              <button
                disabled={detail.designRunning}
                onClick={() => {
                  setError('')
                  if (root.kind === 'remote') {
                    void runCapabilityAction(root, {
                      type: 'sidebar',
                      id,
                      expectedHash: detail.hash,
                      enabled: !detail.hasSidebar,
                    }).catch((e) => setError(String(e)))
                    return
                  }
                  void window.cclinkStudio.customCapability
                    .setSidebar({
                      workspaceRef: root,
                      id,
                      expectedHash: detail.hash,
                      enabled: !detail.hasSidebar,
                    })
                    .catch((e) => setError(String(e)))
                }}
              >
                {detail.hasSidebar ? '使用默认列表' : '启用自定义左栏'}
              </button>
            ) : (
              <button
                onClick={() =>
                  void showMode(id, 'design', {
                    draft: '请生成 sidebar.html，使用共享选区与中栏联动，并启用自定义左栏。',
                  })
                }
              >
                定制左栏
              </button>
            )}
          </div>
        )}
      {(error || page?.dataError) && <small role="alert">{error || page?.dataError}</small>}
      {enabled ? (
        <div className="cc-slot" ref={ref} />
      ) : (
        <div className="cc-list">
          {detail?.sidebarFallback && <p>{detail.sidebarFallback}</p>}
          {files.map(({ path }) => (
            <button
              key={path}
              aria-pressed={page.view?.selection?.path === path}
              title={path}
              onClick={() => selectFile(id, path)}
            >
              {path.split('/').pop()}
            </button>
          ))}
          {!files.length && (
            <small>
              {detail?.status === 'ready'
                ? '暂无可列出的数据文件'
                : id
                  ? '请在中栏查看能力状态'
                  : '从上方选择自定义能力'}
            </small>
          )}
        </div>
      )}
    </section>
  )
}
