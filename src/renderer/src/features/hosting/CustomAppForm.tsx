import { useState } from 'react'
import { isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { projectRequest } from '../personal-app/ProjectAppControls'
import type { useHostingCatalog } from '../personal-app/HostingPage'
export function CustomAppForm({
  catalog,
  close,
}: {
  catalog: ReturnType<typeof useHostingCatalog>
  close: () => void
}) {
  const { root, state, managed, send, busy, ref, generation, launch, message } = catalog
  const [standalone, setStandalone] = useState(false)
  const [name, rename] = useState('')
  const [pin, setPin] = useState(false)
  const init = async () => {
    try {
      message('')
      const result = await projectRequest(root, 'projectInit')
      if (!isWorkspaceTargetCurrent({ ref, generation })) return
      if (result.error) message(result.error)
      else await send({ action: 'list' })
    } catch {
      message('初始化失败，请在项目设置检查 Git')
    }
  }
  const add = async () => {
    if (!name.trim() || busy || !state?.git) return
    const result = await send({
      action: 'add',
      name: name.trim(),
      pin,
      dashboard: !!managed && !standalone,
    })
    if (result?.created) {
      close()
      launch(result.created)
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void add()
      }}
    >
      <strong>新建自定义应用</strong>
      {state?.git ? (
        <>
          <input
            aria-label="前端名称"
            placeholder="前端名称，例如运营看板"
            maxLength={32}
            autoFocus
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
          <label>
            <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />{' '}
            设为默认应用
          </label>
          {managed && (
            <label>
              <input
                type="checkbox"
                checked={!standalone}
                onChange={(e) => setStandalone(!e.target.checked)}
              />{' '}
              关联管理后台 API · 测试统计
            </label>
          )}
          <p>
            {managed && !standalone
              ? '先显示示例。需管理端批准和本机授权后，才可读取最新批次汇总。'
              : '独立 React 页面 · 隔离预览。'}
            源码写入应用/前端/，不会自动提交。
          </p>
          <button className="primary" disabled={busy || !name.trim()}>
            创建并预览
          </button>
        </>
      ) : (
        <>
          <p>自定义前端需要独立的本地 Git 仓库。</p>
          <button type="button" disabled={busy} onClick={() => void init()}>
            初始化本地 Git
          </button>
        </>
      )}
      <button type="button" onClick={close}>
        取消
      </button>
    </form>
  )
}
