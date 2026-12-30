import type { ComposerEditorHandle } from '../../features/agent-composer/composer-handle'
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { focusedWorkbenchViewport, visibleWorkbenchRect } from '@shared/workbench-viewport'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isRegisteredSite } from '@shared/registered-application'
import { belongsToWorkspace, useTabStore } from '../../stores/tab-store'
import { useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { inlineImageBlob } from '../../utils/image-clipboard'
import type { ImageAcquisition } from '../agent-conversations/image-import-jobs'
import { resolveGroups } from '../editor-groups/editor-groups'
import { mainWindowTabs, useEditorGroupsStore } from '../editor-groups/editor-groups-store'

export function useActiveTabCapture(
  add: (acquire: ImageAcquisition) => void,
  textareaRef: RefObject<ComposerEditorHandle | null>,
) {
  const workspaceKey = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  const tabScope = useTabStore((s) => s.tabScope)
  const tabs = useTabStore((s) => s.tabs)
  const activeId = useTabStore((s) => s.activeTabId)
  const placements = useWorkbenchWindowStore((s) => s.placements)
  const layout = useEditorGroupsStore((s) => s.layouts[tabScope ?? workspaceKey ?? 'global'])
  const { tab, group } = useMemo(() => {
    const visibleTabs = mainWindowTabs(tabs, placements, tabScope).filter((item) =>
      belongsToWorkspace(item, workspaceKey, tabScope),
    )
    const groups = resolveGroups(visibleTabs, activeId, layout)
    return {
      tab: visibleTabs.find((item) => item.id === activeId),
      group: groups.split ? groups.focused : 'single',
    }
  }, [tabs, placements, tabScope, workspaceKey, activeId, layout])
  const id = tab?.id
  const restricted = tab?.type === 'browser' && isRegisteredSite(tab.initialUrl)
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef<symbol | null>(null)

  useLayoutEffect(() => {
    const viewport = id && focusedWorkbenchViewport(id)
    const measure = () => setVisible(Boolean(viewport && visibleWorkbenchRect(viewport)))
    measure()
    if (!viewport || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [id, group])

  // Invalidate only this acquisition. The shared import job owns draft changes and other batches.
  useLayoutEffect(() => {
    setBusy(false)
    return () => {
      pending.current = null
    }
  }, [id, group, tabScope, workspaceKey, visible, restricted])

  const disabledReason = !tab
    ? '左侧没有激活的标签页'
    : restricted
      ? '项目应用不支持截图'
      : !visible
        ? '左侧工作台当前不可见'
        : busy
          ? '正在截取当前标签页'
          : undefined

  function capture() {
    if (!tab || disabledReason || pending.current) return
    add(async (signal) => {
      const request = Symbol()
      pending.current = request
      setBusy(true)
      const finish = () => {
        if (pending.current === request) {
          pending.current = null
          setBusy(false)
        }
      }
      signal.addEventListener('abort', finish, { once: true })
      const changed = new Error('截图区域已变化，请重新截取')
      try {
        const workspace = captureActiveWorkspaceTarget()
        const viewport = focusedWorkbenchViewport(tab.id)
        const rect = viewport && visibleWorkbenchRect(viewport)
        if (!viewport || !rect) throw changed
        const data = await window.cclinkStudio.window.captureWorkbenchTab(tab.id)
        const current = visibleWorkbenchRect(viewport)
        if (
          pending.current !== request ||
          !isWorkspaceTargetCurrent(workspace) ||
          focusedWorkbenchViewport(tab.id) !== viewport ||
          !current ||
          current.x !== rect.x ||
          current.y !== rect.y ||
          current.width !== rect.width ||
          current.height !== rect.height
        )
          throw changed
        const blob = data && inlineImageBlob(data)
        if (!blob || !blob.size || blob.type !== 'image/png') throw Error()
        const file = new File([blob], `标签页截图-${Date.now()}.png`, { type: blob.type })
        textareaRef.current?.focus({ preventScroll: true })
        return file
      } catch (cause) {
        if (cause === changed) throw changed
        throw new Error('截取标签页失败，请确认内容已加载并保持可见后重试')
      } finally {
        signal.removeEventListener('abort', finish)
        finish()
      }
    })
  }

  return { title: `截取当前标签页：${tab?.title || '未命名'}`, disabledReason, capture }
}
