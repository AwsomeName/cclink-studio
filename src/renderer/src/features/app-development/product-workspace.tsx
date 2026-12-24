import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import type { ProductSnapshot, ProductNode } from '@shared/app-development'
import { isOwnerConversationId } from '@shared/owner/profile'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useFsStore } from '../../stores/fs-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { useActiveLocalRoot, currentLocalRoot } from '../workspace-open/project-tools'
import { revealInFileTree } from '../workspace-open/diary-files'
import {
  AppDevelopmentTree,
  AppDevelopmentDetail,
  type AppDevelopmentViewProps,
} from './AppDevelopmentViews'
import { observeProduct } from './product-observer'

type ProductView = AppDevelopmentViewProps & { conversationId: string | null; checking: boolean }
const empty: ProductView = {
  snapshot: null,
  selected: null,
  notice: '',
  revealVersion: 0,
  conversationId: null,
  checking: true,
  onRefresh: () => {},
  onSelect: () => {},
  onReveal: () => {},
}
const useProduct = create<ProductView>(() => empty)

function showProductPanel() {
  const ui = useUIStore.getState()
  ui.showPanel('workspace-home')
  if (ui.agentPanelMode !== 'right') ui.setAgentPanelMode('right', 'user')
  ui.showAgentChat()
}

// Only identity belongs in the tab snapshot. Keep the last unambiguous target
// through a temporary disappearance so a returning object can reclaim its draft.
function objectKey(snapshot: ProductSnapshot, node: ProductNode) {
  return JSON.stringify([snapshot.productId, node.kind, node.featureId, node.id])
}

function startSession(root: string, tabId: string, generation: number) {
  const current = () =>
    useWorkspaceStore.getState().generation === generation &&
    currentLocalRoot() === root &&
    useTabStore.getState().activeTabId === tabId
  const tab = () => useTabStore.getState().tabs.find((t) => t.id === tabId)
  let wanted = tab()?.productSelection
  let confirming = false
  const remember = (node: ProductNode | null) => {
    const title = node ? 'App 开发 · ' + node.name : 'App 开发'
    if (tab()?.title === title && tab()?.productSelection === wanted) return
    useTabStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title, productSelection: wanted } : t)),
    }))
  }
  const onSelect = (node: ProductNode) => {
    const { snapshot, checking } = useProduct.getState()
    if (!current() || !snapshot?.nodes.includes(node) || checking) return
    if (node.bindable) wanted = objectKey(snapshot, node)
    remember(node)
    useProduct.setState((s) => ({
      selected: node,
      revealVersion: s.revealVersion + 1,
      conversationId: useAgentStore.getState().activeConversationId,
      notice: node.bindable ? '' : '仅供查看，当前对象未绑定会话',
    }))
    showProductPanel()
  }
  const observer = observeProduct(
    window.cclinkStudio.fs,
    root,
    (snapshot, notice) => {
      if (!current()) return
      const prior = useProduct.getState().selected
      const selected =
        snapshot?.nodes.find((n) => n.bindable && objectKey(snapshot, n) === wanted) ?? null
      if (!selected && wanted && snapshot && !notice)
        notice = snapshot.complete
          ? '原对象已失联或有冲突，请核对功能目录'
          : '目录尚未读全，原对象等待核对'
      if (!confirming && prior?.bindable && !selected && snapshot?.complete) {
        // Confirm suspicious transitions once, including a silent external move.
        confirming = true
        observer.refresh()
        return
      }
      confirming = false
      remember(selected)
      useProduct.setState({ snapshot, notice, selected, checking: false })
    },
    () => {
      if (current()) useProduct.setState({ checking: true, notice: '正在核对产品目录…' })
    },
  )
  useProduct.setState({
    ...empty,
    conversationId: useAgentStore.getState().activeConversationId,
    onSelect,
    onRefresh: observer.refresh,
    onReveal: async (node) => {
      if (!current() || !useProduct.getState().snapshot?.nodes.includes(node)) return
      useUIStore.getState().showPanel('files')
      let path = root
      for (const part of node.path.split('/')) {
        if (!current() || !(await useFsStore.getState().refreshDir(path))) return
        path += '/' + part
      }
      await revealInFileTree(path, current)
    },
  })
  window.addEventListener('focus', observer.refresh)
  showProductPanel()
  return () => {
    window.removeEventListener('focus', observer.refresh)
    observer.stop()
    useProduct.setState(empty)
  }
}

export function useProductSession(tabId: string | null) {
  const root = useActiveLocalRoot()
  const generation = useWorkspaceStore((s) => s.generation)
  useLayoutEffect(() => {
    if (tabId && root) return startSession(root, tabId, generation)
  }, [tabId, root, generation])
  const { selected, snapshot, conversationId, checking } = useProduct()
  const chatId = useAgentStore((s) => s.activeConversationId)
  const eligible = useAgentStore((s) => {
    const chat = s.conversations[chatId]
    const ref = chat?.runtime.workspaceRef
    return (
      !!chat &&
      !chat.archivedAt &&
      !chat.hubSource &&
      !chat.handoff?.remote?.active &&
      !isOwnerConversationId(chatId) &&
      ref?.kind === 'local' &&
      ref.path === root
    )
  })
  useLayoutEffect(() => {
    if (
      !tabId ||
      !root ||
      checking ||
      !eligible ||
      chatId !== conversationId ||
      !snapshot ||
      !selected?.bindable
    )
      return
    const key = JSON.stringify([root, objectKey(snapshot, selected), selected.roundId])
    useAgentStore.getState().setProductContext(chatId, {
      key,
      target: objectKey(snapshot, selected),
      name: selected.name,
      path: selected.path,
      round: selected.roundId,
    })
    return () => useAgentStore.getState().setProductContext(chatId)
  }, [root, tabId, chatId, conversationId, eligible, checking, selected, snapshot])
}

export function ProductSidebar() {
  return <AppDevelopmentTree {...useProduct()} />
}
export function ProductDetail() {
  return <AppDevelopmentDetail {...useProduct()} />
}
export function ProductHeader() {
  const { selected, onSelect, checking } = useProduct()
  const context = useAgentStore((s) => s.conversations[s.activeConversationId]?.productContext)
  const label = checking
    ? '正在核对目录'
    : !selected
      ? '在左侧选择功能或画面'
      : !selected.bindable
        ? '仅查看 · 未绑定对象'
        : context
          ? selected.name + ' · ' + (selected.roundId ?? '未分轮')
          : '关联当前会话'
  return (
    <button
      type="button"
      className="appdev-context"
      disabled={!selected || checking}
      title={selected?.path}
      onClick={() => selected && onSelect(selected)}
    >
      <span>App 开发</span>
      <strong>{label}</strong>
      {selected && !checking && <span>定位 ↖</span>}
    </button>
  )
}
