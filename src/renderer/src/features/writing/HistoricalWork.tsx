import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { WorkTaskDocument } from '@shared/work-task/work-task-file'
import { WORK_TASK_STATUS_LABEL } from '@shared/work-task/work-task-file'
import { useTabStore } from '../../stores/tab-store'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import { ConversationMarkdown } from '../../components/common/ConversationMarkdown'
import { belongsToProject, showBoundChat } from '../agent-conversations/project-conversations'
import { runningAffairTab } from '../running-work/workspace-work'
import { isManuscript } from './documents'
import { openWriting, writingError } from './open-writing'
import { openVideo } from '../media-production/video-navigation'
import { readVideoProjectId } from '../media-production/video-project-file'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'

const useHistory = create<{ path: string; id: string } | null>(() => null)
registerAgentPanelSurface({
  id: 'historical-work',
  useClaim() {
    const history = useHistory()
    const path = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath)
    const chat = useAgentStore((s) => (history ? s.conversations[history.id] : undefined))
    const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
    if (!history || history.path !== path || !chat || !belongsToProject(chat, ref, undefined))
      return null
    return () => (
      <div className="history-source">
        <div className="history-bar">
          原会话 · 只读{' '}
          <button onClick={() => useHistory.setState(null, true)}>返回当前会话</button>
        </div>
        {chat.messages.map((m) => (
          <article key={m.id}>
            <b>{m.role === 'user' ? '你' : 'Agent'}</b>
            <ConversationMarkdown
              source={
                m.rawText ||
                m.content
                  .filter((b) => b.type === 'text')
                  .map((b) => b.text)
                  .join('\n')
              }
            />
          </article>
        ))}
      </div>
    )
  },
})
export function HistoricalWork({
  path,
  raw,
  document,
  affair,
  issue,
}: {
  path: string
  raw: string
  document: WorkTaskDocument | null
  affair: WebAffair | null
  issue?: string | null
}) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const [choose, setChoose] = useState(false)
  const [source, setSource] = useState(false)
  const props = document?.properties
  const targets = props?.resources.filter((r) => r.access === 'write' && isManuscript(r.path)) ?? []
  useEffect(
    () => () => {
      if (useHistory.getState()?.path === path) useHistory.setState(null, true)
    },
    [path],
  )
  if (ref.kind !== 'local') return null
  const current = () =>
    useTabStore.getState().getActiveTab()?.filePath === path &&
    useWorkspaceStore.getState().activeWorkspaceRef === ref
  const original = async () => {
    const result = await window.cclinkStudio.workTask.getSession({ path })
    if (!current()) return
    if (!result.success) throw Error(result.error)
    const chat = result.data && useAgentStore.getState().conversations[result.data]
    if (!chat || !belongsToProject(chat, ref, undefined)) throw Error('在这个项目中没有找到原会话')
    useHistory.setState({ path, id: chat.id }, true)
    showBoundChat()
  }
  const resume = (target: string) =>
    void openWriting(ref.path, ref.path + '/' + target, { goal: document?.goal }).catch(
      writingError,
    )
  const video = async () => {
    const folder = props?.resources.find((r) => r.access === 'write')
    const id = folder && (await readVideoProjectId(ref.path + '/' + folder.path))
    if (!id) throw Error('找不到原视频工程，请核对工程目录')
    if (current()) await openVideo(ref.path, { id, title: props!.title })
  }
  return (
    <div className="work-task-view">
      <div className="history-bar">
        历史工作 · {props ? WORK_TASK_STATUS_LABEL[props.status] : '格式有误'}
        {props && <button onClick={() => void original().catch(writingError)}>打开原会话</button>}
        {!!targets.length && props?.mode === 'writing' && (
          <button
            onClick={() => (targets.length > 1 ? setChoose(!choose) : resume(targets[0].path))}
          >
            用写作能力继续
          </button>
        )}
        {props?.mode === 'ai-video' && (
          <button onClick={() => void video().catch(writingError)}>打开视频工程</button>
        )}
        {props?.mode === 'publishing' &&
          (affair ? (
            <button onClick={() => useTabStore.getState().openTab(runningAffairTab(ref, affair))}>
              打开发布记录
            </button>
          ) : (
            <span>{issue || '正在核对发布记录'}</span>
          ))}
        <button onClick={() => setSource(!source)}>{source ? '查看正文' : '查看原文'}</button>
        {choose && (
          <div>
            选择要继续处理的文稿
            {targets.map((t) => (
              <button key={t.path} onClick={() => resume(t.path)}>
                {t.path}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="history-source">
        {source || !document ? (
          <pre style={{ whiteSpace: 'pre-wrap' }}>{raw}</pre>
        ) : (
          <>
            <h2>{props?.title}</h2>
            <ConversationMarkdown source={document.body} />
          </>
        )}
      </div>
    </div>
  )
}
