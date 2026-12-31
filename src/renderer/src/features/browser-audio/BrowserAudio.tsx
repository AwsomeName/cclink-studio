import { useEffect, useRef, type ReactElement, type RefObject } from 'react'
import type { BrowserAudioTab } from '@shared/ipc/browser'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconPageAudio } from '../../components/common/Icons'
import { BrowserIdentityIcon } from '../tab-identity/TabIdentityIcon'
import { browserMonogram } from '../tab-identity/tab-identity'
import { openAudioTab, setTabsMuted } from './browser-audio-store'
import './browser-audio.css'

export interface AudioGroup {
  key: string
  label: string
  tabs: BrowserAudioTab[]
  hidden: boolean
}

/** 标签和列表共用的静音按钮；不激活标签。 */
export function TabMuteButton({
  tab,
  title,
  className = '',
  size = 12,
}: {
  tab: BrowserAudioTab
  title: string
  className?: string
  size?: number
}): ReactElement {
  const label = tab.muted
    ? `网页已静音：点击取消静音（${title}）`
    : `网页正在播放声音：点击静音（${title}）`
  return (
    <button
      type="button"
      className={`page-audio-button ${tab.muted ? 'muted' : ''} ${className}`}
      title={label}
      aria-label={label}
      aria-pressed={tab.muted}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
      }}
      onClick={(event) => {
        event.stopPropagation()
        void setTabsMuted([tab], !tab.muted)
      }}
    >
      <IconPageAudio muted={tab.muted} size={size} />
    </button>
  )
}

/** 项目条上的喇叭；点击只展开来源列表，不切换项目。 */
export function ProjectAudioButton({
  tabs,
  label,
  open,
  summary = false,
  onToggle,
}: {
  tabs: BrowserAudioTab[]
  label: string
  open: boolean
  summary?: boolean
  onToggle: (anchor: HTMLButtonElement) => void
}): ReactElement {
  const playing = tabs.filter((tab) => !tab.muted).length
  const muted = playing === 0
  const text = muted
    ? `${label}：${tabs.length} 个网页已静音（点击查看）`
    : `${label}：${playing} 个网页正在播放声音（点击查看或静音）`
  return (
    <button
      type="button"
      className={`page-audio-button ${summary ? 'page-audio-summary' : 'project-audio-button'} ${muted ? 'muted' : ''}`}
      title={text}
      aria-label={text}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={(event) => onToggle(event.currentTarget)}
    >
      <IconPageAudio muted={muted} size={12} />
      {(summary || tabs.length > 1) && <span className="page-audio-count">{tabs.length}</span>}
    </button>
  )
}

export function AudioSourcesPopover({
  anchorRef,
  groups,
  onClose,
}: {
  anchorRef: RefObject<HTMLButtonElement | null>
  groups: AudioGroup[]
  onClose: () => void
}): ReactElement | null {
  const firstRef = useRef<HTMLButtonElement>(null)
  const tabs = groups.flatMap((group) => group.tabs)
  const empty = tabs.length === 0
  useEffect(() => {
    if (empty) onClose()
  }, [empty, onClose])
  if (empty) return null
  const unmuted = tabs.filter((tab) => !tab.muted)
  return (
    <FloatingSurface
      open
      anchorRef={anchorRef}
      initialFocusRef={firstRef}
      role="dialog"
      className="page-audio-popover"
      gap={6}
      onRequestClose={onClose}
      onEscape={() => {
        onClose()
        anchorRef.current?.focus()
      }}
    >
      {groups.map((group) => (
        <section key={group.key} aria-label={`${group.label} 的发声网页`}>
          <header>
            <strong>{group.label}</strong>
            <span>{group.hidden ? '未显示在项目条中' : '播放声音的网页'}</span>
          </header>
          {group.tabs.map((tab) => {
            const title = tab.title || '未命名网页'
            return (
              <div key={tab.tabId} className="page-audio-row">
                <button
                  ref={tab === tabs[0] ? firstRef : undefined}
                  type="button"
                  className="page-audio-open"
                  title={title}
                  onClick={() => {
                    onClose()
                    void openAudioTab(tab)
                  }}
                >
                  <BrowserIdentityIcon
                    faviconUrl={tab.faviconUrl}
                    monogram={browserMonogram({ url: tab.url, pageTitle: title, siteName: null })}
                    account={null}
                  />
                  <span>
                    <span>{title}</span>
                    <small>
                      {tab.muted ? '已静音，仍在播放' : '正在播放声音'}
                      {tab.detached && ' · 独立窗口'}
                    </small>
                  </span>
                </button>
                <TabMuteButton tab={tab} title={title} size={13} />
              </div>
            )
          })}
        </section>
      ))}
      {unmuted.length > 1 && (
        <button
          type="button"
          className="page-audio-mute-all"
          onClick={() => void setTabsMuted(unmuted, true)}
        >
          全部静音
        </button>
      )}
    </FloatingSurface>
  )
}
