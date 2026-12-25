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
  onOverview: () => {},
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
  let deferred: { key: string; reveal: boolean } | undefined
  const remember = (node: ProductNode | null) => {
    const title = node ? 'App 开发 · ' + node.name : 'App 开发'
    if (tab()?.title === title && tab()?.productSelection === wanted) return
    useTabStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title, productSelection: wanted } : t)),
    }))
  }
  const onSelect = (node: ProductNode) => {
    const { snapshot, checking } = useProduct.getState()
    if (!current() || !snapshot?.nodes.includes(node)) return
    if (checking) {
      if (node.bindable) {
        deferred = { key: objectKey(snapshot, node), reveal: false }
        useProduct.setState({ notice: '正在核对目录，确认后切换到「' + node.name + '」' })
      }
      return
    }
    // Inspecting a different, unverified node must not make a later focus
    // refresh navigate back to a previously selected unrelated feature.
    if (node.bindable) wanted = objectKey(snapshot, node)
    else if (objectKey(snapshot, node) !== wanted) wanted = undefined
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
      const { selected: prior, snapshot: previous } = useProduct.getState()
      if ((!snapshot || snapshot.status === 'error') && previous?.nodes.length) {
        const nodes = previous.nodes.map((node) => ({ ...node, bindable: false }))
        notice = '读取失败，以下为上次结果，已过期。请重新扫描。'
        snapshot = {
          ...previous,
          nodes,
          complete: false,
          status: 'error',
          issues: snapshot?.issues ?? [notice],
        }
        const selected = nodes.find((n) => n.key === prior?.key) ?? null
        deferred = undefined
        confirming = false
        useProduct.setState({ snapshot, notice, selected, checking: false })
        return
      }
      const verified = snapshot?.nodes.find((n) => n.bindable && objectKey(snapshot, n) === wanted)
      const preview =
        prior &&
        !prior.bindable &&
        snapshot?.productId === useProduct.getState().snapshot?.productId
          ? snapshot?.nodes.find(
              (n) =>
                !n.bindable &&
                n.key === prior.key &&
                objectKey(snapshot, n) === objectKey(snapshot, prior),
            )
          : undefined
      const selected = verified ?? preview ?? null
      if (!selected && wanted && snapshot && !notice) {
        const matches = snapshot.nodes.filter((n) => objectKey(snapshot, n) === wanted)
        const name = prior?.name ?? matches[0]?.name
        const subject = name ? '「' + name + '」' : '原对象'
        notice = !snapshot.complete
          ? '目录尚未读全，' + subject + '等待核对'
          : matches.length > 1
            ? subject +
              '标识冲突，共 ' +
              matches.length +
              ' 处。' +
              matches
                .slice(0, 2)
                .map((n) => n.path)
                .join('、')
            : matches.length === 1
              ? subject + '暂不能绑定，请检查对象诊断'
              : subject + '已失联，请核对功能目录'
      }
      if (!confirming && prior?.bindable && !selected && snapshot?.complete) {
        // Confirm suspicious transitions once, including a silent external move.
        confirming = true
        observer.refresh()
        return
      }
      confirming = false
      const request = deferred
      deferred = undefined
      const target =
        request && snapshot?.nodes.find((n) => n.bindable && objectKey(snapshot, n) === request.key)
      if (request && !target) notice = '请求的对象待核对，已取消定位。' + notice
      remember(selected)
      useProduct.setState({ snapshot, notice, selected, checking: false })
      if (target) {
        onSelect(target)
        if (request?.reveal) useProduct.getState().onReveal(target)
      }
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
    // Leaving an object also releases the Agent binding. Its draft stays with the object.
    onOverview: () => {
      if (!current()) return
      wanted = undefined
      deferred = undefined
      confirming = false
      remember(null)
      useProduct.setState((s) => ({ selected: null, notice: s.checking ? s.notice : '' }))
    },
    onReveal: async (node) => {
      const relevant = () => {
        const state = useProduct.getState()
        return (
          current() &&
          !state.checking &&
          state.selected === node &&
          useUIStore.getState().activePanel === 'files'
        )
      }
      const { snapshot, checking } = useProduct.getState()
      if (!current() || !snapshot?.nodes.includes(node)) return
      if (checking) {
        if (node.bindable) deferred = { key: objectKey(snapshot, node), reveal: true }
        useProduct.setState({ notice: '正在核对目录，确认位置后再打开文件面板' })
        return
      }
      if (snapshot.status === 'error') {
        useProduct.setState({ notice: '上次结果已过期，请重新扫描后再定位' })
        return
      }
      useUIStore.getState().showPanel('files')
      let path = root
      for (const part of node.path.split('/')) {
        if (!relevant() || !(await useFsStore.getState().refreshDir(path))) return
        path += '/' + part
      }
      if (relevant()) await revealInFileTree(path, relevant)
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
      checking: useProduct.getState().checking,
    })
    return () => useAgentStore.getState().setProductContext(chatId)
  }, [root, tabId, chatId, conversationId, eligible, selected, snapshot])
  // Keep editing the same draft during a rescan. Only sending is paused.
  useLayoutEffect(() => {
    const store = useAgentStore.getState()
    const context = store.conversations[chatId]?.productContext
    if (context && chatId === conversationId && context.checking !== checking)
      store.setProductContext(chatId, { ...context, checking })
  }, [checking, chatId, conversationId])
}

export function ProductSidebar() {
  const projectName = useActiveLocalRoot()?.split('/').filter(Boolean).at(-1)
  return <AppDevelopmentTree {...useProduct()} projectName={projectName} />
}
export function ProductDetail() {
  return <AppDevelopmentDetail {...useProduct()} />
}
export function ProductHeader() {
  const { selected, onSelect, checking, snapshot, notice } = useProduct()
  const context = useAgentStore((s) => s.conversations[s.activeConversationId]?.productContext)
  const feature = snapshot?.nodes.find(
    (n) => n.kind === 'feature' && n.id === selected?.featureId && n.bindable,
  )
  const name =
    selected && feature && feature !== selected
      ? feature.name + ' / ' + selected.name
      : selected?.name
  const label = checking
    ? '正在核对目录'
    : !selected
      ? notice || '在左侧选择功能或画面'
      : name + ' · ' + (selected.bindable ? (selected.roundId ?? '未分轮') : '仅查看')
  const action =
    !selected || checking
      ? null
      : !selected.bindable
        ? '未绑定 · 定位'
        : context
          ? '定位 ↖'
          : '关联当前会话'
  return (
    <button
      type="button"
      className="appdev-context"
      disabled={!selected || checking}
      title={selected ? label + ' · ' + selected.path : label}
      onClick={() => selected && onSelect(selected)}
    >
      <span>{selected ? '当前对象' : 'App 开发'}</span>
      <strong>{label}</strong>
      {action && <span>{action}</span>}
    </button>
  )
}
