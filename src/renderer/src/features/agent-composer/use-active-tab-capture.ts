import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { focusedWorkbenchViewport, visibleWorkbenchRect } from '@shared/workbench-viewport'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isRegisteredSite } from '@shared/registered-application'
import { useToastStore } from '../../components/common/Toast'
import { belongsToWorkspace, useTabStore } from '../../stores/tab-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { inlineImageBlob } from '../../utils/image-clipboard'
import { useEditorGroupsStore } from '../editor-groups/editor-groups-store'

export function useActiveTabCapture(
  scope: string | undefined,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  imageDisabledReason?: string,
) {
  const workspaceKey = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  const tabScope = useTabStore((s) => s.tabScope)
  const active = useTabStore((s) => s.tabs.find((tab) => tab.id === s.activeTabId))
  const detached = useWorkbenchWindowStore(
    (s) => active && isDetachedFromMain(s.placements[active.id]),
  )
  const tab =
    active && !detached && belongsToWorkspace(active, workspaceKey, tabScope) ? active : undefined
  const id = tab?.id
  const restricted = tab?.type === 'browser' && isRegisteredSite(tab.initialUrl)
  const layout = useEditorGroupsStore((s) => s.layouts[tabScope ?? workspaceKey ?? 'global'])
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
  }, [id, layout])

  // A late screenshot must never land in a different draft or follow a Tab switch.
  useLayoutEffect(() => {
    setBusy(false)
    return () => {
      pending.current = null
    }
  }, [scope, imageDisabledReason, id, tabScope, workspaceKey, visible, restricted])

  const disabledReason = !tab
    ? '左侧没有激活的标签页'
    : restricted
      ? '项目应用不支持截图'
      : !visible
        ? '左侧工作台当前不可见'
        : busy
          ? '正在截取当前标签页'
          : undefined

  async function capture(addImages: (files: File[]) => void) {
    if (!tab || disabledReason || imageDisabledReason || pending.current) return
    const request = Symbol()
    pending.current = request
    setBusy(true)
    try {
      const workspace = captureActiveWorkspaceTarget()
      const viewport = focusedWorkbenchViewport(tab.id)
      const rect = viewport && visibleWorkbenchRect(viewport)
      if (!viewport || !rect) throw Error()
      const data = await window.cclinkStudio.window.captureWorkbenchTab(tab.id)
      if (pending.current !== request) return
      const current = visibleWorkbenchRect(viewport)
      if (
        !isWorkspaceTargetCurrent(workspace) ||
        focusedWorkbenchViewport(tab.id) !== viewport ||
        !current ||
        current.x !== rect.x ||
        current.y !== rect.y ||
        current.width !== rect.width ||
        current.height !== rect.height
      ) {
        useToastStore.getState().show('截图区域已变化，请重新截取', 'warning')
        return
      }
      const blob = data && inlineImageBlob(data)
      if (!blob || !blob.size || blob.type !== 'image/png') throw Error()
      addImages([new File([blob], `标签页截图-${Date.now()}.png`, { type: blob.type })])
      textareaRef.current?.focus({ preventScroll: true })
    } catch {
      if (pending.current === request)
        useToastStore.getState().show('截取标签页失败，请确认内容已加载并保持可见后重试', 'error')
    } finally {
      if (pending.current === request) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  return { title: `截取当前标签页：${tab?.title || '未命名'}`, disabledReason, capture }
}
