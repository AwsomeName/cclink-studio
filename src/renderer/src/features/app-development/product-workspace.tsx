import { projectView } from '@shared/project-view'
import { workspaceRefLabel, type ProjectRef } from '@shared/workspace-ref'
import { projectCurrent } from '../remote-session/project-session-port'
import { useCclinkStore } from '../../stores/cclink-store'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
import { selectProjectConversation } from '../agent-conversations/project-conversations'
import { useLayoutEffect } from 'react'
import { productObjectKey, productNodeRound } from '@shared/app-development'
import { useProduct, empty, type ProductView } from './product-view-state'
import { ProductTreeActions } from './ProductTreeActions'
import type {
  ProductCasesAction,
  ProductCasesActionInput,
  ProductCasesResult,
  ProductCasesSnapshot,
  ProductDefineAction,
  ProductDefineActionInput,
  ProductDefineResult,
  ProductDevelopAction,
  ProductDevelopActionInput,
  ProductDevelopResult,
  ProductIterateAction,
  ProductIterateActionInput,
  ProductIterateResult,
  ProductIterateSnapshot,
  ProductNode,
  ProductScan,
  ProductSnapshot,
} from '@shared/app-development'
import { isOwnerConversationId } from '@shared/legacy-owner'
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
  type ProductTreeLayout,
} from './AppDevelopmentViews'
import { setProductLocator } from './product-locate'
import { observeProduct } from './product-observer'
import {
  productCacheKey,
  recallProduct,
  rememberProduct,
  rememberProductView,
} from './product-snapshot-cache'

function showProductPanel() {
  const ui = useUIStore.getState()
  ui.showPanel('workspace-home')
  if (ui.agentPanelMode !== 'right') ui.setAgentPanelMode('right', 'user')
  ui.showAgentChat()
}

// Only identity belongs in the tab snapshot. Keep the last unambiguous target
// through a temporary disappearance so a returning object can reclaim its draft.
function objectKey(snapshot: ProductSnapshot, node: ProductNode) {
  return productObjectKey(snapshot.productId, node)
}

function startSession(ref: ProjectRef, tabId: string, generation: number, cacheKey: string) {
  const root = ref.path
  const { readOnly } = projectView(ref, 'app-development')
  const active = projectCurrent(ref)
  let disposed = false
  const current = () =>
    !disposed &&
    active() &&
    (ref.kind === 'remote' || currentLocalRoot() === root) &&
    useTabStore.getState().activeTabId === tabId
  const tab = () => useTabStore.getState().tabs.find((t) => t.id === tabId)
  let wanted = tab()?.productSelection
  let wantedVia = tab()?.productVia
  let confirming = false
  let deferred: { key: string; via?: string; reveal: boolean; overview?: boolean } | undefined
  const remember = (node: ProductNode | null) => {
    const title = node ? 'App 开发 · ' + node.name : 'App 开发'
    if (
      tab()?.title === title &&
      tab()?.productSelection === wanted &&
      tab()?.productVia === wantedVia
    )
      return
    useTabStore.setState((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === tabId ? { ...t, title, productSelection: wanted, productVia: wantedVia } : t,
      ),
    }))
  }
  // A reference stays open only while its user still refers to this one source.
  const matchesReference = (refs: string[], target: ProductNode) => {
    if (!target.id) return false
    const scoped = target.featureId ? `${target.featureId}/${target.id}` : null
    return refs.includes(target.id) || (scoped !== null && refs.includes(scoped))
  }
  const findVia = (snapshot: ProductSnapshot, node: ProductNode | null) =>
    (wantedVia &&
      node?.id &&
      snapshot.nodes.find(
        (n) => objectKey(snapshot, n) === wantedVia && matchesReference(n.references, node),
      )) ||
    null
  const onSelect = (
    node: ProductNode,
    via?: ProductNode,
    stateName?: string | null,
    overview = false,
  ) => {
    const { snapshot, checking } = useProduct.getState()
    if (!current() || !snapshot?.nodes.includes(node)) return
    if (checking) {
      if (node.bindable) {
        deferred = {
          key: objectKey(snapshot, node),
          via: via && objectKey(snapshot, via),
          overview,
          reveal: false,
        }
        useProduct.setState({ notice: '正在核对目录，确认后切换到「' + node.name + '」' })
      }
      return
    }
    // Inspecting a different, unverified node must not make a later focus
    // refresh navigate back to a previously selected unrelated feature.
    if (node.bindable) wanted = objectKey(snapshot, node)
    else if (objectKey(snapshot, node) !== wanted) wanted = undefined
    wantedVia = via && node !== via ? objectKey(snapshot, via) : undefined
    remember(node)
    const defaultState =
      stateName !== undefined ? stateName : (node.screenSpec?.states[0]?.name ?? null)
    useProduct.setState((s) => ({
      selected: node,
      selectedState: defaultState,
      via: findVia(snapshot, node),
      actionFeedback: null,
      revealVersion: s.revealVersion + 1,
      overviewVersion: overview ? s.revealVersion + 1 : s.overviewVersion,
      conversationId: s.process?.discussion ?? useAgentStore.getState().activeConversationId,
      notice:
        snapshot.status === 'error'
          ? snapshot.issues.join('；')
          : node.bindable
            ? ''
            : '仅供查看，当前对象未绑定会话',
    }))
    showProductPanel()
  }
  const onSelectState = (node: ProductNode, stateName: string, via?: ProductNode) => {
    if (!current()) return
    const currentSelected = useProduct.getState().selected
    if (currentSelected === node && (via ?? null) === useProduct.getState().via) {
      useProduct.setState({ selectedState: stateName })
      return
    }
    onSelect(node, via, stateName)
  }
  const currentScan = () => {
    const scan = useProduct.getState().snapshot as ProductScan | null
    return current() && scan?.activationGeneration === generation ? scan : null
  }
  let focusAfterWrite: string | undefined
  const observer = observeProduct(
    window.cclinkStudio.fs,
    ref,
    generation,
    (snapshot, notice) => {
      if (!current()) return
      const { selected: prior, snapshot: previous } = useProduct.getState()
      if (!snapshot && previous) {
        const nodes = previous.nodes.map((node) => ({ ...node, bindable: false }))
        notice = '上次结果已过期。' + notice
        const stale: ProductSnapshot = {
          ...previous,
          nodes,
          complete: false,
          status: 'error',
          issues: [notice],
        }
        const selected = nodes.find((n) => n.key === prior?.key) ?? null
        deferred = undefined
        confirming = false
        useProduct.setState({ snapshot: stale, notice, selected, via: null, checking: false })
        return
      }
      if (focusAfterWrite && snapshot?.complete) {
        const next = snapshot.nodes.find((n) => n.path === focusAfterWrite && n.bindable)
        if (next) {
          wanted = objectKey(snapshot, next)
          wantedVia = undefined
          deferred = { key: wanted, reveal: false }
        }
        focusAfterWrite = undefined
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
      const via = snapshot && findVia(snapshot, selected)
      if (selected && !via) wantedVia = undefined
      remember(selected)
      const mockupOrigin = snapshot?.mockupOrigin
      const { selectedState: prevState, mockupOrigin: priorOrigin } = useProduct.getState()
      const nextStates = [
        ...(selected?.screenSpec?.states.map((s) => s.name) ?? []),
        ...(selected?.alternativeSpec?.states.map((s) => s.name) ?? []),
      ]
      const selectedState =
        selected?.key === prior?.key &&
        prevState &&
        ((mockupOrigin &&
          mockupOrigin === priorOrigin &&
          selected?.mockupPath === prior?.mockupPath &&
          selected?.alternativeMockupPath === prior?.alternativeMockupPath) ||
          nextStates.length === 0 ||
          nextStates.includes(prevState))
          ? prevState
          : (nextStates[0] ?? null)
      useProduct.setState((s) => ({
        snapshot,
        mockupOrigin,
        notice,
        selected,
        selectedState,
        via,
        checking: false,
        casesReloadToken: (s.casesReloadToken ?? 0) + 1,
      }))
      // A dirty scan or a pending removal confirmation never gets here.
      if (snapshot && current()) {
        const failed = () => {
          if (current() && useProduct.getState().snapshot === snapshot)
            useProduct.setState({ notice: '资料确认失败，请刷新后重试' })
        }
        void window.cclinkStudio.fs.acceptProductScan(snapshot.scanSequence).then((ok) => {
          if (!ok) failed()
        }, failed)
      }
      if (snapshot?.complete) rememberProduct(cacheKey, { snapshot, mockupOrigin, generation })
      if (target) {
        const owner = request?.via
          ? snapshot?.nodes.find((n) => objectKey(snapshot, n) === request.via)
          : undefined
        onSelect(target, owner, undefined, request?.overview)
        if (request?.reveal) useProduct.getState().onReveal(target)
      }
    },
    () => {
      if (current()) useProduct.setState({ checking: true, notice: '正在核对产品目录…' })
    },
    () => currentScan()?.scanSequence,
  )
  const onDefineAction = async (
    payload: ProductDefineActionInput,
  ): Promise<ProductDefineResult | null> => {
    const state = useProduct.getState()
    if (!current() || state.actionBusy || state.checking) return null
    const startedKey = state.selected?.key
    useProduct.setState({ actionBusy: true, actionFeedback: null })
    try {
      const result = await window.cclinkStudio.fs.productDefineAction({
        ...payload,
        workspacePath: root,
      } as ProductDefineAction)
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      const feedbackText = result.message
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode
          ? { actionFeedback: { tone: 'ok', text: feedbackText, action: result.action } }
          : {}),
      })
      observer.refresh()
      return result
    } catch (error) {
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      const text = error instanceof Error ? error.message : '操作失败，请刷新后重试'
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode ? { actionFeedback: { tone: 'error', text } } : {}),
      })
      observer.refresh()
      return null
    }
  }
  const onDevelopAction = async (
    payload: ProductDevelopActionInput,
  ): Promise<ProductDevelopResult | null> => {
    const state = useProduct.getState()
    if (!current() || state.actionBusy || state.checking) return null
    const startedKey = state.selected?.key
    useProduct.setState({ actionBusy: true, actionFeedback: null })
    try {
      const result = await window.cclinkStudio.fs.productDevelopAction({
        ...payload,
        workspacePath: root,
      } as ProductDevelopAction)
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      const feedbackText = result.message
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode
          ? { actionFeedback: { tone: 'ok', text: feedbackText, action: result.action } }
          : {}),
      })
      observer.refresh()
      return result
    } catch (error) {
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      const text = error instanceof Error ? error.message : '开发派工操作失败，请刷新后重试'
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode ? { actionFeedback: { tone: 'error', text } } : {}),
      })
      observer.refresh()
      return null
    }
  }
  const onReadCases = async (featurePath: string): Promise<ProductCasesSnapshot | null> => {
    const scan = currentScan()
    if (!scan) return null
    const result = await window.cclinkStudio.fs.readProductCases({
      workspaceRef: ref,
      scanSequence: scan.scanSequence,
      featurePath,
    })
    return currentScan() === scan ? result : null
  }
  const onCasesAction = async (
    payload: ProductCasesActionInput,
  ): Promise<ProductCasesResult | null> => {
    const state = useProduct.getState()
    if (!current() || state.actionBusy || state.checking) return null
    const startedKey = state.selected?.key
    useProduct.setState({ actionBusy: true, actionFeedback: null })
    try {
      const result = await window.cclinkStudio.fs.productCasesAction({
        ...payload,
        workspacePath: root,
      } as ProductCasesAction)
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode
          ? { actionFeedback: { tone: 'ok', text: result.message, action: result.action } }
          : {}),
      })
      observer.refresh()
      return result
    } catch (error) {
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      const text = error instanceof Error ? error.message : '用例操作失败，请刷新后重试'
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode ? { actionFeedback: { tone: 'error', text } } : {}),
      })
      return null
    }
  }
  const onReadIterate = async (featurePath: string): Promise<ProductIterateSnapshot | null> => {
    const scan = currentScan()
    if (!scan) return null
    const result = await window.cclinkStudio.fs.readProductIterate({
      workspaceRef: ref,
      scanSequence: scan.scanSequence,
      featurePath,
    })
    return currentScan() === scan ? result : null
  }
  const onIterateAction = async (
    payload: ProductIterateActionInput,
  ): Promise<ProductIterateResult | null> => {
    const state = useProduct.getState()
    if (!current() || state.actionBusy || state.checking) return null
    const startedKey = state.selected?.key
    useProduct.setState({ actionBusy: true, actionFeedback: null })
    try {
      const result = await window.cclinkStudio.fs.productIterateAction({
        ...payload,
        workspacePath: root,
      } as ProductIterateAction)
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      const feedbackText = result.message
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode
          ? { actionFeedback: { tone: 'ok', text: feedbackText, action: result.action } }
          : {}),
      })
      observer.refresh()
      return result
    } catch (error) {
      if (!current()) return null
      const stillSameNode = useProduct.getState().selected?.key === startedKey
      const text = error instanceof Error ? error.message : '迭代验收操作失败，请刷新后重试'
      useProduct.setState({
        actionBusy: false,
        ...(stillSameNode ? { actionFeedback: { tone: 'error', text } } : {}),
      })
      return null
    }
  }
  // Show the last good result at once. It stays in the checking state, so edits
  // and sending wait for the scan that the observer has just started.
  const cached = recallProduct(cacheKey, generation)
  const restored =
    cached?.snapshot.nodes.find((n) => n.bindable && objectKey(cached.snapshot, n) === wanted) ??
    null
  useProduct.setState({
    ...empty,
    ...(cached && {
      snapshot: cached.snapshot,
      mockupOrigin: cached.mockupOrigin,
      selected: restored,
      selectedState:
        restored && cached.view?.selectedKey === restored.key
          ? cached.view.selectedState
          : (restored?.screenSpec?.states[0]?.name ??
            restored?.alternativeSpec?.states[0]?.name ??
            null),
      via: findVia(cached.snapshot, restored),
      notice: '先显示上次内容，正在核对最新资料…',
    }),
    conversationId: useAgentStore.getState().activeConversationId,
    readOnly,
    onViewRun: readOnly
      ? undefined
      : (id) => {
          if (!current()) return
          const prior = useProduct.getState().process
          const active = useAgentStore.getState().activeConversationId
          const discussion = prior?.id === active ? prior.discussion : active
          if (!selectProjectConversation({ kind: 'local', path: root }, undefined, id)) {
            useProduct.setState({ notice: '该后台会话已关闭或不在当前项目，请在会话列表中核对。' })
            return
          }
          useProduct.setState({ process: id === discussion ? undefined : { id, discussion } })
          showProductPanel()
        },
    onSelect,
    onSelectState,
    onTreeAction: readOnly
      ? undefined
      : async (input, preserveSelection) => {
          const state = useProduct.getState()
          if (!current() || state.actionBusy || state.checking) throw Error('请等待目录核对完成')
          useProduct.setState({ actionBusy: true, actionFeedback: null })
          const write = input.action !== 'previewSource' && input.action !== 'previewCopy'
          try {
            const result = await window.cclinkStudio.fs.productTreeAction({
              ...input,
              workspacePath: root,
            })
            if (!current()) throw Error('工作空间已切换')
            if (write && !preserveSelection) {
              if (input.action === 'delete') state.onOverview()
              else focusAfterWrite = result.path
            }
            return result
          } finally {
            if (current()) {
              useProduct.setState({ actionBusy: false })
              if (write) observer.refresh()
            }
          }
        },
    onDefineAction: readOnly ? undefined : onDefineAction,
    onDevelopAction: readOnly ? undefined : onDevelopAction,
    onReadCases,
    onCasesAction: readOnly ? undefined : onCasesAction,
    onPreviewRound: readOnly
      ? undefined
      : async (input) => {
          if (!current()) throw Error('工作空间已切换')
          const result = await window.cclinkStudio.fs.previewProductRound({
            ...input,
            workspacePath: root,
          })
          if (!current()) throw Error('工作空间已切换')
          return result
        },
    onReadIterate,
    onIterateAction: readOnly ? undefined : onIterateAction,
    onClearFeedback: () => {
      if (current()) useProduct.setState({ actionFeedback: null })
    },
    onRefresh: observer.refresh,
    // Leaving an object also releases the Agent binding. Its draft stays with the object.
    onOverview: () => {
      if (!current()) return
      wanted = undefined
      wantedVia = undefined
      deferred = undefined
      confirming = false
      remember(null)
      useProduct.setState((s) => ({
        selected: null,
        selectedState: null,
        via: null,
        notice: s.checking || s.snapshot?.status === 'error' ? s.notice : '',
      }))
    },
    onReveal: async (node) => {
      const relevant = () => {
        const state = useProduct.getState()
        return (
          current() &&
          !state.checking &&
          !!state.snapshot?.nodes.includes(node) &&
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
      if (ref.kind === 'remote') {
        openRemoteFile(
          ref,
          node.kind === 'feature' || node.kind === 'group' ? node.path + '/node.yaml' : node.path,
          { viewOnly: true },
        )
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
  if (!readOnly)
    setProductLocator((place) => {
      const { snapshot } = useProduct.getState()
      const node = snapshot?.nodes.find((n) =>
        'path' in place
          ? place.path === root + '/' + n.path
          : n.bindable && objectKey(snapshot, n) === place.target,
      )
      if (!current() || !node) return false
      onSelect(node)
      return true
    })
  // A run may end without a receipt (and hence without a filesystem notification).
  const unsubscribe = readOnly
    ? undefined
    : useAgentStore.subscribe((next, previous) => {
        if (!current()) return
        const { process, snapshot } = useProduct.getState()
        if (process && next.activeConversationId !== process.id)
          useProduct.setState({ process: undefined })
        if (next.conversations === previous.conversations) return
        const ended = (job?: { conversationId?: string; runId?: string }) =>
          !!job?.conversationId &&
          !!job.runId &&
          previous.conversations[job.conversationId]?.activeRunId === job.runId &&
          next.conversations[job.conversationId]?.activeRunId !== job.runId
        if (
          snapshot?.nodes.some(
            (n) =>
              ended(n.screenWorkflow?.lastRedraw) ||
              ended(n.featureWorkflow?.caseRun) ||
              n.featureWorkflow?.iterateJobs?.some(ended) ||
              n.featureWorkflow?.devJobs?.some(ended),
          )
        )
          observer.refresh()
      })
  window.addEventListener('focus', observer.refresh)
  showProductPanel()
  return () => {
    disposed = true
    if (!readOnly) setProductLocator()
    window.removeEventListener('focus', observer.refresh)
    unsubscribe?.()
    observer.stop()
    const { selected, selectedState } = useProduct.getState()
    rememberProductView(
      cacheKey,
      selected ? { selectedKey: selected.key, selectedState: selectedState ?? null } : undefined,
    )
    useProduct.setState(empty)
  }
}

export function useProductSession(tabId: string | null) {
  const root = useActiveLocalRoot()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const generation = useWorkspaceStore((s) => s.generation)
  const committing = useWorkspaceStore((s) => s.committing)
  const cacheKey = useCclinkStore((s) =>
    ref.kind === 'global' ? null : productCacheKey(ref, s.session.user?.id),
  )
  useLayoutEffect(() => {
    if (
      !committing &&
      tabId &&
      cacheKey &&
      ref.kind !== 'global' &&
      (ref.kind === 'remote' || root)
    )
      return startSession(ref, tabId, generation, cacheKey)
  }, [tabId, ref, root, generation, cacheKey, committing])
  const { selected, snapshot, conversationId, checking } = useProduct()
  const chatId = useAgentStore((s) => s.activeConversationId)
  const eligible = useAgentStore((s) => {
    const chat = s.conversations[chatId]
    const ref = chat?.runtime.workspaceRef
    return (
      !!chat &&
      !chat.archivedAt &&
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
    // 保留首轮原有草稿键。显式产品轮次独立于旧 rounds/*.yaml 的同名标识。
    const round = selected.screenWorkflow?.productRound ?? selected.featureWorkflow?.productRound
    const key = JSON.stringify([
      root,
      objectKey(snapshot, selected),
      round && round !== 'R1' ? { productRound: round } : selected.roundId,
    ])
    useAgentStore.getState().setProductContext(chatId, {
      key,
      target: objectKey(snapshot, selected),
      name: selected.name,
      path: selected.path,
      round: productNodeRound(selected),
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
  const projectName = useWorkspaceStore((s) => workspaceRefLabel(s.activeWorkspaceRef))
  const layout = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.productTree)
  const view = useProduct()
  const { treeEdit, snapshot, onTreeAction } = view
  return (
    <>
      {treeEdit && snapshot && onTreeAction && (
        <ProductTreeActions
          placement="context"
          initialEdit={treeEdit.action}
          node={treeEdit.node}
          snapshot={snapshot}
          busy={view.checking || view.actionBusy}
          run={(input) => onTreeAction(input, true)}
          onDismiss={() => useProduct.setState({ treeEdit: undefined })}
        />
      )}
      <AppDevelopmentTree
        key={useWorkspaceStore((s) => s.generation)}
        {...view}
        projectName={projectName}
        layout={layout}
        onLayout={saveTreeLayout}
      />
    </>
  )
}
function saveTreeLayout(productTree: ProductTreeLayout) {
  useTabStore.setState((s) => ({
    tabs: s.tabs.map((t) =>
      t.id === s.activeTabId && t.type === 'app-development' ? { ...t, productTree } : t,
    ),
  }))
}
export function ProductDetail() {
  const view = useProduct()
  const generation = useWorkspaceStore((s) => s.generation)
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const scope = useCclinkStore((s) =>
    ref.kind === 'remote' ? productCacheKey(ref, s.session.user?.id) : '',
  )
  return <AppDevelopmentDetail key={generation + scope} {...view} />
}
function targetName({ selected, via, snapshot }: ProductView): string {
  if (!selected) return ''
  const feature =
    via ?? snapshot?.nodes.find((n) => n.kind === 'feature' && n.id === selected.featureId)
  return feature && feature !== selected ? feature.name + ' / ' + selected.name : selected.name
}

/** Hint and starters beside the composer. A starter only fills the draft, sending stays manual. */
export function useProductComposerHints(conversationId: string) {
  const view = useProduct()
  const bound = useAgentStore((s) => !!s.conversations[conversationId]?.productContext)
  const { selected, via, snapshot } = view
  if (view.readOnly || !bound || !selected || !snapshot) return undefined
  const sibling = snapshot.nodes.find(
    (n) => n.kind === 'screen' && n !== selected && n.parentKey === selected.parentKey,
  )
  const prompts = via
    ? [`「${via.name}」用到了这个画面的哪些行为？`, '改动这个画面会影响哪些功能？']
    : selected.kind === 'screen'
      ? [
          '这个画面的说明还缺什么？',
          sibling ? `和「${sibling.name}」对照，有没有矛盾？` : '断网、出错和中断时怎么表现？',
        ]
      : selected.kind === 'scene'
        ? ['触发条件、系统响应和结果写清楚了吗？', '这个场景牵涉哪些画面？']
        : selected.kind === 'feature'
          ? ['接下来最该补哪一项？', '画面和场景有没有遗漏？']
          : ['这个分组里的功能划分合理吗？', '哪项功能应该先做？']
  return {
    hint: `当前上下文：${targetName(view)}${via ? ' · 只读引用' : ''}（${productNodeRound(selected) ?? '未分轮'}）`,
    prompts,
  }
}

export function ProductHeader() {
  const view = useProduct()
  const { selected, via, onSelect, checking, notice } = view
  const root = useActiveLocalRoot()
  const project = root?.split('/').filter(Boolean).at(-1)
  const context = useAgentStore((s) => s.conversations[s.activeConversationId]?.productContext)
  const bound =
    context && selected && view.snapshot && context.target === objectKey(view.snapshot, selected)
  const warning = checking
    ? '正在核对目录'
    : !selected
      ? notice || '未选择对象'
      : !selected.bindable
        ? '待核对，仅供查看'
        : via
          ? '只读引用'
          : !bound
            ? '未关联当前会话'
            : ''
  const process = view.process
  if (process && root)
    return (
      <button
        type="button"
        className="appdev-context is-process"
        onClick={() => {
          if (
            !selectProjectConversation({ kind: 'local', path: root }, undefined, process.discussion)
          )
            useProduct.setState({
              process: undefined,
              notice: '原讨论已关闭，请在会话列表中选择。',
            })
          else useProduct.setState({ process: undefined })
        }}
      >
        ← 返回刚才的讨论
      </button>
    )
  const label = selected ? targetName(view) : '项目总览'
  return (
    <button
      type="button"
      className={`appdev-context${warning ? ' is-warn' : ''}`}
      disabled={!selected || checking}
      title={[project, selected?.path, warning].filter(Boolean).join(' · ')}
      onClick={() => selected && onSelect(selected, via ?? undefined, view.selectedState)}
    >
      <strong>{label}</strong>
      {selected && <span>{productNodeRound(selected) ?? '未分轮'}</span>}
      {warning && <i>{warning}</i>}
      {selected && !checking && <em>{selected.bindable && !bound ? '关联当前会话' : '定位 ↖'}</em>}
    </button>
  )
}
