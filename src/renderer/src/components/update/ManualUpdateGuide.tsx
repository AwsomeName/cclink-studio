import type { UpdateInstallImpact, UpdateSnapshot } from '@shared/update'
import { describeTask, viewUpdateTask } from '../../features/update/update-tasks'
import { viewTerminalSession } from '../../features/terminal/view-terminal-session'
import { useUpdateStore } from '../../stores/update-store'
import { useTabStore } from '../../stores/tab-store'
import { activateOrFocusTab, revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import { useToastStore } from '../common/Toast'

function Step({
  number,
  title,
  children,
}: {
  number: number
  title: string
  children: React.ReactNode
}) {
  return (
    <li>
      <span className="update-step-num">{number}</span>
      <div>
        <strong>{title}</strong>
        <span>{children}</span>
      </div>
    </li>
  )
}

async function viewWork(item: UpdateInstallImpact) {
  try {
    if (item.editorTabId) {
      const tab = useTabStore
        .getState()
        .tabs.find((tab) => tab.id === item.editorTabId && tab.dirty)
      if (!tab) throw Error('文档状态已变化，请重新检查')
      await activateOrFocusTab(tab.id, revealTabFromConversation)
    } else if (item.terminal) {
      await viewTerminalSession(item.terminal.sessionId)
    } else if (item.run) {
      const task = await describeTask(item.run)
      if (!task.task && task.createdAt == null) throw Error('任务状态已变化，请重新检查')
      await viewUpdateTask(task)
    }
    // Keep the guide while the user works. Reopening from the status bar allows a recheck.
    useUpdateStore.setState({ panelOpen: false })
  } catch (error) {
    useToastStore
      .getState()
      .show(error instanceof Error ? error.message : '未能打开工作项', 'error')
  }
}

export function ManualUpdateGuide({ snapshot }: { snapshot: UpdateSnapshot }) {
  const guide = snapshot.manualGuide
  if (!guide || !snapshot.availableRelease) return null
  const { step, impacts } = guide
  const version = 'v' + snapshot.availableRelease.version
  const inApps = snapshot.installedInApplications
  const label = snapshot.currentAppFolderLabel
  const folder = !label || label === '当前所在文件夹' ? '其他文件夹' : `「${label}」文件夹`
  const icon = (
    <>
      「<b>CCLink Studio 开源版</b>」
    </>
  )
  if (step === 'work')
    return (
      <>
        <div className="update-message update-notice" role="status">
          <strong>{version} 安装包已通过安全检查并在访达中打开</strong>
          <span>
            请先处理下方未完成的工作，再退出 Studio 完成替换。项目、设置和历史会话都会保留。
          </span>
        </div>
        <div className="update-message update-warn" role="status">
          <strong>退出前请先处理以下 {impacts.length} 项工作</strong>
          <span>为避免丢失未保存内容或中断任务，处理完成后请点击“重新检查”，再退出 Studio。</span>
        </div>
        <ul className="update-impact-list">
          {impacts.map((item, index) => (
            <li key={index}>
              <div>
                <strong>
                  {item.editorTabId ? '未保存文档 · ' : ''}
                  {item.label}
                </strong>
                <span>{item.editorTabId ? '还有未保存的修改，请先按 ⌘S 保存。' : item.detail}</span>
              </div>
              {(item.editorTabId || item.run || item.terminal) && (
                <button type="button" onClick={() => void viewWork(item)}>
                  查看
                </button>
              )}
            </li>
          ))}
        </ul>
      </>
    )
  if (step === 'confirm')
    return (
      <>
        <div className="update-message update-notice" role="status">
          <strong>确认退出 Studio 去完成{inApps ? '替换' : '安装'}？</strong>
          <span>
            Studio
            退出后将看不到此提示。当前工作现场已确认可安全保存，退出后请在访达中完成下面两步。
          </span>
        </div>
        <ol className="update-guide-steps">
          <Step number={1} title={inApps ? '拖入「应用程序」并选择替换' : '拖入「应用程序」文件夹'}>
            在已打开的访达窗口中，把{icon}拖入「应用程序」
            {inApps
              ? '，系统提示时点击「替换」。'
              : `（当前旧版在${folder}，拖入时不会弹出“替换”提示）。`}
          </Step>
          <Step
            number={2}
            title={
              inApps ? '从「应用程序」重新打开并确认版本' : '从「应用程序」重新打开，并删掉旧版'
            }
          >
            从「应用程序」重新打开{icon}，确认底部版本号变为 <b>{version}</b>
            {inApps ? '。' : ` 后，把${folder}里的旧版移到废纸篓。`}
          </Step>
        </ol>
      </>
    )
  return (
    <>
      <div className="update-message update-notice" role="status">
        <strong>{version} 安装包已通过安全检查并打开</strong>
        <span>
          安装包已在访达窗口中打开。
          {inApps
            ? '请先完成第 1 步退出 Studio，退出后还要在访达中完成第 2、3 步。'
            : `当前旧版位于${folder}（不在「应用程序」内），拖入时不会出现「替换」提示，装好后请顺手删掉旧版。`}
        </span>
      </div>
      <div className="update-guide-group">
        <div>
          在 Studio 内完成<em>项目、设置与会话记录均会保留</em>
        </div>
        <ol className="update-guide-steps">
          <Step number={1} title="完全退出当前 Studio">
            点击下方“退出 Studio”或按 <kbd>⌘Q</kbd> 退出旧版，避免替换时系统提示“正在使用中”。
          </Step>
        </ol>
      </div>
      <div className="update-guide-group">
        <div>
          退出后，在访达中完成<em>关闭 Studio 后此弹窗将消失，请先记下这两步</em>
        </div>
        <ol className="update-guide-steps">
          <Step
            number={2}
            title={inApps ? '拖入「应用程序」并选择替换' : '拖入「应用程序」完成安装'}
          >
            在已打开的访达窗口中，将{icon}图标拖到「应用程序（Applications）」
            {inApps ? '，出现提示时点击「替换」。' : '文件夹（不会弹出替换提示）。'}
          </Step>
          <Step number={3} title={inApps ? '重新打开并确认版本' : '从「应用程序」打开并清理旧版'}>
            从「应用程序」重新打开{icon}。确认底部版本号变为 <b>{version}</b>
            {inApps
              ? '（或设置页变为官方签名版本），即表示完成。'
              : ` 后，请把${folder}里的旧版移到废纸篓，避免误开旧版。`}
          </Step>
        </ol>
      </div>
    </>
  )
}
