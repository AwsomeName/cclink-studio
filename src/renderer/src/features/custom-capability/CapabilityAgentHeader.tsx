import { useCclinkStore } from '../../stores/cclink-store'
import { useAppPageStore } from '../../stores/app-page-store'
import {
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import { useAgentStore } from '../../stores/agent-store'
import { showMode, useCapabilities } from './custom-capability-store'
export function CapabilityAgentHeader({ id }: { id: string }) {
  const page = useCapabilities((s) => s.pages[id])
  const root = useCapabilities((s) => s.root)
  const remote = root?.kind === 'remote' ? root : undefined
  const host = useCodexHostSessionStore((s) =>
    remote?.transport === 'codexhost' ? codexHostWorkspaceEntry(s, remote) : undefined,
  )
  const local = useAgentStore((s) => s.activeConversationId)
  const link = useCclinkStore((s) => s.selectedSessionId)
  const active = remote
    ? remote.transport === 'codexhost'
      ? (host?.selectedSessionId ?? '')
      : link
    : local
  const canUse = useCapabilities((s) => s.canUseAgent)
  const closed = host?.data?.chatEnabled === false
  if (!page) return null
  const { mode, view, conversationId, pending } = page
  const design = mode === 'design'
  return (
    <section className="cc-agent cc-panel" data-mode={mode}>
      {closed && remote ? (
        <div role="status">
          远程对话已关闭，能力页面可继续查看。
          <button
            onClick={() =>
              useAppPageStore.getState().openSettings('codexhost:' + remote.endpointId)
            }
          >
            开启远程对话
          </button>
        </div>
      ) : remote && !canUse ? (
        <div>当前连接没有可用的远端 Agent</div>
      ) : null}
      <div className="cc-row">
        <div className="cc-modes">
          {(['work', 'design'] as const).map((m) => (
            <button
              key={m}
              disabled={!!remote && !canUse}
              aria-pressed={m === mode}
              onClick={() => void showMode(id, m)}
            >
              {m === 'work' ? '工作模式' : '定制模式'}
            </button>
          ))}
        </div>
        <button
          disabled={pending || (!!remote && !canUse)}
          onClick={() => void showMode(id, mode, { replace: true })}
        >
          新开会话
        </button>
      </div>
      <div className="cc-scope">
        {remote
          ? design
            ? '默认只改能力目录'
            : '在远端项目中执行'
          : design
            ? '默认只改能力目录，运行前自动快照。修改业务数据请切到工作模式。'
            : '带入当前选区，按会话权限操作项目文件。调整页面或规则请切到定制模式。'}
      </div>
      <div className="cc-tags">
        <span>{page.detail?.name}</span>
        {design && <span>main.html</span>}
        {view?.selection && (
          <span title={view.selection.summary}>选区 · {view.selection.title}</span>
        )}
      </div>
      {pending ? (
        <small>正在打开会话…</small>
      ) : (
        active !== conversationId && (
          <div className="cc-row">
            当前不是该能力的会话
            <button onClick={() => void showMode(id, mode)}>返回能力会话</button>
          </div>
        )
      )}
    </section>
  )
}
