import { useUIStore } from '../../stores/ui-store'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import { contentPresentation } from '../../utils/content-presentation'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../common/Toast'
import { workspaceRefKey } from '@shared/workspace-ref'
import './content-presentation.css'

export function ContentPresentationBar({ tab }: { tab?: Tab }): React.ReactElement | null {
  const presentation = tab ? contentPresentation(tab) : null
  if (!tab || !presentation || presentation.options.length < 2) return null
  return (
    <div className="content-presentation-bar" role="region" aria-label="当前内容版面">
      <strong>{presentation.label}</strong>
      <label>
        打开方式 <OpenAsSelect tab={tab} presentation={presentation} />
      </label>
      <span title={presentation.detail}>{presentation.detail}</span>
    </div>
  )
}

export function openAs(tab: Tab, mode: string): void {
  void useCommandStore
    .getState()
    .executeCommand(`workbench.openAs.${mode}`, {
      source: 'toolbar',
      target: {
        kind: 'tab',
        tabId: tab.id,
        tabType: tab.type,
        workspaceKey: tab.workspaceRef ? workspaceRefKey(tab.workspaceRef) : null,
      },
    })
    .then((result) => {
      if (!result.ok) useToastStore.getState().show(result.message ?? '打开方式切换失败', 'error')
    })
}

export function OpenAsSelect({
  tab,
  presentation,
}: {
  tab: Tab
  presentation: NonNullable<ReturnType<typeof contentPresentation>>
}): React.ReactElement {
  return (
    <select
      className="content-open-as"
      aria-label="打开方式"
      value={presentation.selected}
      disabled={presentation.options.length < 2}
      onChange={(event) => {
        openAs(tab, event.target.value)
      }}
    >
      {presentation.options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  )
}
/** Browser toolbar slot: only rendered when the page has a real alternative (local HTML source). */
export function BrowserOpenAs({ tab }: { tab: Tab }): React.ReactElement | null {
  const hosting = useUIStore((s) => s.activePanel === 'frontend-hosting')
  const presentation = contentPresentation(tab)
  if (
    tab.hostingNarrow ||
    (hosting && (tab.hostingEntryId || presentation?.options.some((o) => o.id === 'source')))
  )
    return (
      <>
        {presentation?.options.some((o) => o.id === 'source') && (
          <button className="page-bar-button" onClick={() => openAs(tab, 'source')}>
            源码
          </button>
        )}
        {tab.filePath && (
          <button
            className="page-bar-button"
            onClick={() => void window.cclinkStudio.fs.revealLocalPath(tab.filePath!)}
          >
            定位文件
          </button>
        )}
        <button
          className="page-bar-button"
          title="仅切换预览宽度，不模拟设备"
          aria-pressed={!!tab.hostingNarrow}
          onClick={() =>
            useTabStore.getState().setHostingBrowser(tab.id, { hostingNarrow: !tab.hostingNarrow })
          }
        >
          {tab.hostingNarrow ? '桌面' : '窄屏'}
        </button>
      </>
    )
  if (!presentation || presentation.options.length < 2) return null
  return <OpenAsSelect tab={tab} presentation={presentation} />
}

export function MarkdownOpenAs({ tabId }: { tabId: string }): React.ReactElement | null {
  const tab = useTabStore((state) => state.tabs.find((item) => item.id === tabId))
  const presentation = tab && contentPresentation(tab)
  if (!tab || !presentation || presentation.options.length < 2) return null
  const source = presentation.selected === 'source'
  return (
    <button
      type="button"
      className="markdown-mode-toggle"
      onClick={() => openAs(tab, source ? 'markdown' : 'source')}
    >
      {source ? '切到正文' : '切到源码'}
    </button>
  )
}
