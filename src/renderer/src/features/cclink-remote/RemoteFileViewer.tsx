import { registerRemoteSelection } from '../context-actions/remote-editor-selection'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import './remote-file.css'
import { tabMatchesWorkspace } from '@shared/tab-workspace'
import { keepUnchanged, loadRemoteImage, remoteFileSource } from './remote-file-source'
import { remoteDocumentReference } from '@shared/remote-file-path'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { KicadDocumentPreview } from '../eda/kicad-document-preview'
import { fileFormat } from '@shared/file-types'
import { useRemoteRecovery } from './remote-recovery'
import { openRemoteFile, refreshRemoteTree } from './remote-file-navigation'
import { openAs, OpenAsSelect } from '../../components/workbench/ContentPresentationBar'
import { contentPresentation } from '../../utils/content-presentation'
import {
  SourceTextArea,
  sourceSelectionRange,
  SourceFindBar,
  useSourceText,
} from '../../components/workbench/source-text-surface'
import {
  IconClipboard,
  IconDownload,
  IconFiles,
  IconRefresh,
  IconSearch,
} from '../../components/common/Icons'
import { FileBarContext, FilePreviewBar } from '../../components/workbench/FilePreviewBar'
import { FilePreviewSurface, type FilePresentation } from '../../components/workbench/FilePreview'
import { RemoteHtmlPreview, type HtmlRecoveryCheck } from './RemoteHtmlPreview'
import {
  lazy,
  Suspense,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'
import type { Tab } from '../../types'
import { copyTextToClipboard } from '../../utils/clipboard'
import type { RemoteStatus } from '@shared/remote-protocol'
import {
  ReadonlyMarkdownDocument,
  ScopedMarkdownDocument,
} from '../markdown/markdown-document-view'
import {
  createRemoteMutationIdentity,
  isRemoteFilePendingMutationReusable,
  type RemoteFilePendingMutation,
} from '@shared/remote-mutation-identity'
import { useCclinkStore, useTabStore } from '../../stores'
import {
  clearRemoteFileDraft,
  registerRemoteFileDraft,
  rememberRemoteFileDraft,
  restoreRemoteFileDraft,
} from '../../utils/remote-file-draft-registry'

const offlineResources = {
  resolve: () => null,
  image: async () => {
    throw Error('远端资源未连接')
  },
  open: () => {},
}

const MarkdownSourceView = lazy(async () => ({
  default: (await import('../markdown/markdown-source-pane')).MarkdownSourceView,
}))

function RemoteSource({
  tabId,
  text,
  file,
  title,
  renderToolbar,
  disabled,
  onChange,
}: {
  text: string
  tabId: string
  file: NonNullable<Tab['remoteFile']>
  title: string
  renderToolbar: (tools: React.ReactNode, find?: React.ReactNode) => React.ReactNode
  disabled: boolean
  onChange?: (next: string) => void
}) {
  const source = useSourceText(text, file, {
    readOnly: !onChange,
    line: file.line,
    findInitiallyOpen: true,
  })
  const readOnlySource = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    const node = source.textareaRef.current
    if (node && !disabled)
      return registerRemoteSelection(tabId, node, () =>
        sourceSelectionRange(node.value, node.selectionStart, node.selectionEnd),
      )
    const pre = readOnlySource.current
    if (pre && !disabled)
      return registerRemoteSelection(tabId, pre, () => {
        const selected = document.getSelection()
        if (!selected?.rangeCount || selected.isCollapsed) return null
        const range = selected.getRangeAt(0)
        if (!pre.contains(range.commonAncestorContainer)) return null
        const prefix = range.cloneRange()
        prefix.selectNodeContents(pre)
        prefix.setEnd(range.startContainer, range.startOffset)
        const from = prefix.toString().length
        return sourceSelectionRange(pre.textContent ?? '', from, from + range.toString().length)
      })
  }, [tabId, source.textareaRef, disabled, text, onChange])
  return (
    <>
      {renderToolbar(
        <>
          {file.line && !source.findQuery ? (
            <span className="page-bar-status">第 {file.line} 行</span>
          ) : null}
          {!source.findOpen && (
            <button
              className="page-bar-button collapsible"
              type="button"
              title="查找"
              aria-label="查找"
              onClick={source.openFind}
            >
              <IconSearch size={14} />
              <span className="page-bar-label">查找</span>
            </button>
          )}
        </>,
        source.findOpen && <SourceFindBar source={source} inputType="search" />,
      )}
      <SourceTextArea
        ref={source.textareaRef}
        readonlyRef={readOnlySource}
        highlight={source.highlight}
        navigation={file}
        aria-label={title + ' 源码'}
        readOnly={!onChange}
        disabled={disabled}
        value={source.value}
        onChange={(event) => onChange?.(source.restoreEol(event.target.value))}
      />
    </>
  )
}

export function RemoteFileViewer({ tab }: { tab: Tab }): React.ReactElement {
  const ref = tab.workspaceRef
  const file = tab.remoteFile
  const viewerAccount = useCclinkStore((s) => (file?.viewOnly ? s.session.user?.id : undefined))
  if (!file || ref?.kind !== 'remote' || !tabMatchesWorkspace(tab, ref))
    return <div role="alert">远程项目身份已失效，请从原项目重新打开文件</div>
  return (
    <RemoteDocumentTab
      key={JSON.stringify([
        tab.id,
        workspaceRefKey(ref),
        ref.path,
        file.path,
        file.viewOnly,
        viewerAccount,
      ])}
      tab={tab}
      workspace={ref}
      remoteFile={file}
    />
  )
}

const errorSources = ['read', 'save', 'download', 'copy'] as const
type ErrorSource = (typeof errorSources)[number]

function RemoteDocumentTab({
  tab,
  workspace,
  remoteFile,
}: {
  tab: Tab
  workspace: RemoteWorkspaceRef
  remoteFile: NonNullable<Tab['remoteFile']>
}) {
  // The component key covers the full workspace identity, including a rebound
  // root. Restoring the same tab with a fresh object must not restart its reads.
  const [ref] = useState(workspace)
  const [preview, setPreview] = useState<FilePresentation>()
  const [prefix, setPrefix] = useState<{ shown: number; total: number }>()
  const [downloading, setDownloading] = useState(false)
  const [content, setContent] = useState<string | null>(null)
  const [savedContent, setSavedContent] = useState<string | null>(null)
  const [sha256, setSha256] = useState<string | null>(null)
  const [complete, setComplete] = useState(false)
  const [status, setStatus] = useState<RemoteStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<Partial<Record<ErrorSource, string | null>>>({})
  const setError = useCallback(
    (from: ErrorSource, message: string | null) =>
      setErrors((current) => ({ ...current, [from]: message })),
    [],
  )
  const [revision, setRevision] = useState(0)
  const [htmlRevision, setHtmlRevision] = useState(0)
  const htmlNeedsReload = useRef<HtmlRecoveryCheck | null>(null)
  const [pendingMutation, setPendingMutation] = useState<RemoteFilePendingMutation | null>(null)
  const [draftError, setDraftError] = useState(false)
  const [conflict, setConflict] = useState(false)
  // A tab can be unmounted and reopened with the same id while an earlier save is pending.
  const lifetime = useRef<symbol | null>(null)
  const saving = useRef<symbol | null>(null)
  const markdownSaveCheck = useRef<(() => void) | null>(null)
  const selectedSessionId = useCclinkStore((state) => state.selectedSessionId)
  const sessions = useCclinkStore((state) => state.sessions)
  const createSession = useCclinkStore((state) => state.createSession)
  const updateTabDirty = useTabStore((state) => state.updateTabDirty)
  const dirty = content !== null && savedContent !== null && content !== savedContent
  // Recoveries arriving during a read collapse into one follow-up read.
  const [recoveryPending, setRecoveryPending] = useState(false)
  const [checking, setChecking] = useState(false)
  const backgroundRead = useRef(false)
  const fullReadActive = useRef(false)
  // Clears any waiting recovery in the same commit, so it cannot replace this full read.
  const readInFull = useCallback(() => {
    backgroundRead.current = false
    setRecoveryPending(false)
    setRevision((v) => v + 1)
  }, [])
  const outdated = useRef(false)
  // At most one outdated reply in a row is dropped, so constant recoveries still make progress.
  const droppedOutdated = useRef(false)
  const saveCount = useRef(0)
  const releaseMedia = useRef<(() => void) | undefined>(undefined)
  const imageListeners = useRef(new Set<() => void>())
  // Lets a check in flight see local work that must not be replaced by its reply.
  const hasLocalWork = dirty || conflict || pendingMutation !== null
  const localWork = useRef(false)
  useLayoutEffect(() => {
    localWork.current = hasLocalWork
  })
  useEffect(
    () => () => {
      releaseMedia.current?.()
      releaseMedia.current = undefined
    },
    [],
  )
  useRemoteRecovery(ref, () => {
    outdated.current = true
    setRecoveryPending(true)
  })
  const writable =
    !remoteFile.viewOnly &&
    !conflict &&
    status?.state === 'online' &&
    status.capabilities.file.write &&
    Boolean(sha256) &&
    complete
  const source = useMemo(() => (status ? remoteFileSource(ref, status) : null), [ref, status])
  // New resources rebuild the editor, so only the read and image permissions may replace them.
  const connected = Boolean(status?.capabilities.file.read)
  const canPreviewImages = Boolean(status?.capabilities.file.preview)
  const resources = useMemo(
    () =>
      connected
        ? {
            resolve: (href: string) => remoteDocumentReference(ref, remoteFile.path, href),
            image: (path: string) => loadRemoteImage(ref, canPreviewImages, path),
            open: (path: string) =>
              openRemoteFile(ref, path, remoteFile.viewOnly ? { viewOnly: true } : undefined),
            subscribe: (listener: () => void) => {
              const listeners = imageListeners.current
              listeners.add(listener)
              return () => {
                listeners.delete(listener)
              }
            },
          }
        : null,
    [connected, canPreviewImages, ref, remoteFile.path, remoteFile.viewOnly],
  )
  async function download() {
    if (!source?.download || downloading) return
    setDownloading(true)
    setError('download', null)
    try {
      await source.download(remoteFile.path)
    } catch (err) {
      setError('download', err instanceof Error ? err.message : '下载失败')
    } finally {
      setDownloading(false)
    }
  }

  useEffect(() => {
    if (remoteFile.viewOnly || content === null) return
    updateTabDirty(tab.id, dirty)
    setDraftError(false)
    if (!complete || !sha256) return
    if (dirty && content !== null && savedContent !== null && sha256) {
      rememberRemoteFileDraft(
        tab.id,
        {
          ref,
          path: remoteFile.path,
          content,
          savedContent,
          sha256,
          ...(pendingMutation ? { pendingMutation } : {}),
        },
        () => setDraftError(true),
      )
    } else if (content !== null && savedContent !== null && !dirty) {
      clearRemoteFileDraft(tab.id)
    }
  }, [
    content,
    complete,
    dirty,
    pendingMutation,
    ref,
    remoteFile.path,
    savedContent,
    sha256,
    tab.id,
    updateTabDirty,
  ])

  useEffect(() => {
    let cancelled = false
    lifetime.current = Symbol()
    // A background read keeps the mounted document and only applies what comes back.
    const background = backgroundRead.current
    backgroundRead.current = false
    fullReadActive.current = !background
    setChecking(background)
    // The stream on screen stays open until something else takes its place.
    const holdMedia = (release?: () => void) => {
      releaseMedia.current?.()
      releaseMedia.current = release
    }
    const clearText = () => {
      setContent(null)
      setSavedContent(null)
      setSha256(null)
    }
    const clearPresentation = () => {
      setComplete(false)
      setPreview(undefined)
      setPrefix(undefined)
      holdMedia()
    }
    if (!background) {
      clearText()
      clearPresentation()
      setConflict(false)
      setStatus(null)
      setPendingMutation(null)
      setLoading(true)
      setError('read', null)
      // A full read already covers any recovery still waiting.
      setRecoveryPending(false)
      droppedOutdated.current = false
    }
    outdated.current = false
    const savesBefore = saveCount.current
    let revoked = false
    /** Asked once per reply or failure: must it be ignored? */
    const shouldDrop = () => {
      if (cancelled) return true
      if (!background) return false
      if (localWork.current || saving.current || saveCount.current !== savesBefore) {
        // Read again after a save. An unsaved draft waits for the next recovery instead.
        if (saving.current || !localWork.current) setRecoveryPending(true)
        return true
      }
      if (outdated.current && !revoked && !droppedOutdated.current) {
        droppedOutdated.current = true
        return true
      }
      droppedOutdated.current = false
      return false
    }
    /** Permissions take effect even if the read fails. Returns whether to go on reading. */
    const checkPermissions = (next: RemoteStatus): boolean => {
      if (saving.current) {
        setRecoveryPending(true)
        return false
      }
      const held = localWork.current
      if (next.state !== 'online' && htmlNeedsReload.current) {
        // Stop executable HTML immediately instead of waiting for its next heartbeat.
        setStatus(next)
        if (!held) {
          revoked = true
          clearPresentation()
          clearText()
        }
      } else if (next.state === 'online') {
        const file = next.capabilities.file
        // Newly granted editing waits for the text it applies to.
        setStatus((current) => {
          const write = file.write && (held || Boolean(current?.capabilities.file.write))
          return { ...next, capabilities: { ...next.capabilities, file: { ...file, write } } }
        })
        if (!file.read) {
          revoked = true
          clearPresentation()
          if (held) {
            setConflict(true)
            setError('read', '远程文件的读取权限已撤销。当前仅显示本机草稿，可复制或重试读取。')
          } else clearText()
        }
      }
      return !held
    }
    async function load() {
      const draft = remoteFile.viewOnly
        ? undefined
        : await restoreRemoteFileDraft(tab.id, ref, remoteFile.path, () => !cancelled)
      if (cancelled) return
      function showUnverifiedDraft(reason: string) {
        if (!draft || cancelled) return
        setConflict(true)
        setError('read', reason + '。当前仅显示本机草稿，可复制或重试读取。')
        setContent(draft.content)
        setSavedContent(draft.savedContent)
      }
      try {
        const nextStatus = await window.cclinkStudio.remote.getStatus(ref)
        if (cancelled) return
        if (!background) setStatus(nextStatus)
        else if (!checkPermissions(nextStatus)) return
        const result = await remoteFileSource(ref, nextStatus).read(remoteFile.path)
        const checkHtml = htmlNeedsReload.current
        const reloadHtml =
          !cancelled &&
          background &&
          checkHtml &&
          result.kind === 'text' &&
          result.complete &&
          (await checkHtml(result.text))
        if (shouldDrop()) {
          if (result.kind === 'preview') result.release?.()
          return
        }
        if (background) {
          if (reloadHtml && checkHtml === htmlNeedsReload.current) setHtmlRevision((v) => v + 1)
          setStatus(nextStatus)
          setError('read', null)
        }
        holdMedia(result.kind === 'preview' ? result.release : undefined)
        if (result.kind === 'preview') {
          clearText()
          setComplete(false)
          setPrefix(undefined)
          setPreview((current) => keepUnchanged(current, result.result))
          return
        }
        if (background) imageListeners.current.forEach((listener) => listener())
        if (!result.complete && draft) {
          showUnverifiedDraft('远程文件未读完')
          return
        }
        setPreview((current) =>
          result.complete ? keepUnchanged(current, result.rendered) : undefined,
        )
        setComplete(result.complete)
        setPrefix(result.prefix)
        if (draft?.path === remoteFile.path && draft.content !== result.text) {
          if (!nextStatus.capabilities.file.write) {
            setConflict(true)
            setError('read', '远程文件已变为只读，已保留未保存的草稿，可复制后重新读取。')
          } else if (!result.sha256 || draft.sha256 !== result.sha256) {
            setConflict(true)
            setError(
              'read',
              '远程版本已变化或缺少版本信息，已保留草稿。请复制草稿，再重新读取并合并。',
            )
          }
          setContent(draft.content)
          setSavedContent(draft.savedContent)
          setSha256(draft.sha256)
          setPendingMutation(draft.pendingMutation ?? null)
        } else {
          setContent(result.text)
          setSavedContent(result.text)
          setSha256(result.sha256 ?? null)
          setPendingMutation(null)
        }
      } catch (error) {
        // A failed check keeps the document on screen unless reading was revoked.
        if (!draft || (background && !revoked)) throw error
        if (shouldDrop()) return
        showUnverifiedDraft(error instanceof Error ? error.message : '远程文件读取失败')
      }
    }
    void load()
      .catch((readError: unknown) => {
        if (shouldDrop()) return
        const message = readError instanceof Error ? readError.message : String(readError)
        setError(
          'read',
          background && !revoked ? '自动核对失败，当前显示的是此前读取的内容：' + message : message,
        )
      })
      .finally(() => {
        if (cancelled) return
        fullReadActive.current = false
        // A save started during a background check still owns the loading state.
        if (saving.current !== lifetime.current) setLoading(false)
        setChecking(false)
      })
    return () => {
      cancelled = true
      lifetime.current = null
    }
  }, [ref, remoteFile.path, remoteFile.viewOnly, revision, tab.id, setError])

  const save = useCallback(async (): Promise<boolean> => {
    if (content === null || savedContent === null || content === savedContent) return true
    const owner = lifetime.current
    if (!owner || saving.current === owner) return false
    if (!writable || !sha256) {
      setError(
        'save',
        status?.state !== 'online'
          ? '远程设备当前离线，无法保存'
          : '当前 Agent 未提供远程文件写入能力',
      )
      return false
    }
    saving.current = owner
    saveCount.current += 1
    setLoading(true)
    setError('save', null)
    try {
      markdownSaveCheck.current?.()
      if (pendingMutation) {
        const current = await window.cclinkStudio.remote.readFile({ ref, path: remoteFile.path })
        if (lifetime.current !== owner) return false
        if (!current.success || !current.file?.complete || !current.file.sha256)
          throw Error('上次保存结果未确认，请检查连接后重试')
        if (current.file.content === content) {
          setSavedContent(content)
          setSha256(current.file.sha256)
          setPendingMutation(null)
          clearRemoteFileDraft(tab.id)
          if (preview) readInFull()
          return true
        }
        if (current.file.sha256 !== sha256) {
          setConflict(true)
          throw Error('远程版本已变化，未再次写入。请复制草稿后重新读取。')
        }
      }
      let session = sessions.find(
        (item) => item.id === selectedSessionId && sessionMatchesRemoteWorkspace(item, ref),
      )
      if (!session) session = await createSession(ref, `文件修改 · ${tab.title}`)
      if (lifetime.current !== owner) return false
      const mutation = isRemoteFilePendingMutationReusable(pendingMutation, session.id, sha256)
        ? pendingMutation
        : { ...createRemoteMutationIdentity(), sessionId: session.id, expectedSha256: sha256 }
      setPendingMutation(mutation)
      rememberRemoteFileDraft(tab.id, {
        ref,
        path: remoteFile.path,
        content,
        savedContent,
        sha256,
        pendingMutation: mutation,
      })
      const result = await window.cclinkStudio.remote.writeFile({
        ref,
        sessionId: session.id,
        operationId: mutation.operationId,
        operationCreatedAt: mutation.operationCreatedAt,
        operationExpiresAt: mutation.operationExpiresAt,
        path: remoteFile.path,
        content,
        expectedSha256: sha256,
      })
      if (lifetime.current !== owner) return false
      if (!result.success) throw new Error(result.error || '远程文件保存失败')
      setError('read', null)
      setSavedContent(content)
      setSha256(result.sha256 ?? null)
      if (!result.sha256 || preview) readInFull()
      setPendingMutation(null)
      clearRemoteFileDraft(tab.id)
      return true
    } catch (saveError) {
      if (lifetime.current !== owner) return false
      setError('save', saveError instanceof Error ? saveError.message : String(saveError))
      return false
    } finally {
      if (saving.current === owner) saving.current = null
      if (lifetime.current === owner) setLoading(false)
    }
  }, [
    content,
    createSession,
    pendingMutation,
    ref,
    remoteFile.path,
    savedContent,
    selectedSessionId,
    sessions,
    sha256,
    status?.state,
    preview,
    tab.id,
    tab.title,
    writable,
    setError,
    readInFull,
  ])

  useEffect(
    () =>
      !writable && !dirty
        ? undefined
        : registerRemoteFileDraft(tab.id, {
            save,
            discard: () => {
              if (savedContent !== null) setContent(savedContent)
              setPendingMutation(null)
              clearRemoteFileDraft(tab.id)
            },
          }),
    [save, savedContent, tab.id, writable, dirty],
  )

  const recovering = conflict && !complete
  const format = fileFormat(remoteFile.path)
  const checkInBackground = hasLocalWork || content !== null || !!preview
  useEffect(() => {
    // A full read may have just started in this commit, before loading is visible.
    if (!recoveryPending || fullReadActive.current || loading || checking) return
    setRecoveryPending(false)
    backgroundRead.current = checkInBackground
    if (checkInBackground) setChecking(true)
    setRevision((v) => v + 1)
  }, [recoveryPending, loading, checking, checkInBackground])
  const kicad = /\.kicad_(sch|pcb)$/i.test(remoteFile.path)
  const remoteTextPreview = complete && (kicad || !!preview)
  const presentation = contentPresentation({ ...tab, remoteTextPreview })
  useEffect(() => {
    if (!remoteTextPreview) return
    useTabStore.getState().setRemoteTextPreview(tab.id, true)
    return () => useTabStore.getState().setRemoteTextPreview(tab.id, false)
  }, [remoteTextPreview, tab.id])

  // Inert projections may show the verified remote snapshot even if a draft
  // conflicts. HTML requires a matching saved version before running scripts.
  const canPresent = complete && !(format === 'html' && conflict)
  const mode = canPresent || format === 'markdown' ? presentation?.selected : 'source'
  const showPreview = !!preview && (content === null || mode === 'preview')
  const editText = writable
    ? (value: string) => {
        if (loading) return
        localWork.current = true
        setContent(value)
        setPendingMutation(null)
      }
    : undefined
  const htmlPreview = mode === 'html' && savedContent !== null && status?.state === 'online'
  const drawingPreview = mode === 'preview' && kicad
  const standaloneBar = (content === null && !showPreview) || htmlPreview
  const location = [status?.endpointName, remoteFile.path].filter(Boolean).join(' · ')
  const reloadLabel = recovering ? '重试读取' : '重新读取'
  const downloadLabel = downloading ? '下载中…' : '下载到本机'
  const renderToolbar = (tools?: React.ReactNode, find?: React.ReactNode) => (
    <FilePreviewBar right={tools}>{find}</FilePreviewBar>
  )
  const fileBar = {
    writable,
    title: location,
    left: (
      <>
        {showPreview && format === 'office' && preview?.kind === 'pdf' && (
          <span className="page-bar-status" title="由原文件转换为 PDF">
            转 PDF
          </span>
        )}
        {content !== null && canPresent && presentation && (
          <OpenAsSelect tab={tab} presentation={presentation} />
        )}
        <span className="page-bar-status" data-dirty={dirty}>
          {dirty ? '未保存' : writable ? '可编辑' : '只读'}
        </span>
        {htmlPreview && (
          <span
            className="page-bar-status remote-file-offline"
            title="离线网页 · 仅使用此项目中的静态资源"
          >
            离线<span>网页</span>
          </span>
        )}
      </>
    ),
    reload: (
      <button
        className="page-bar-button collapsible"
        type="button"
        title={reloadLabel}
        aria-label={reloadLabel}
        disabled={loading}
        onClick={() => {
          if (recovering) {
            readInFull()
            return
          }
          if (dirty && !window.confirm('重新读取会放弃当前未保存的远程修改，是否继续？')) return
          if (dirty) clearRemoteFileDraft(tab.id)
          setErrors({})
          readInFull()
        }}
      >
        <IconRefresh size={14} />
        <span className="page-bar-label">{reloadLabel}</span>
      </button>
    ),
    actions: (
      <>
        <button
          className="page-bar-button collapsible collapsible-early"
          type="button"
          title="刷新文件树"
          aria-label="刷新文件树"
          onClick={() => refreshRemoteTree(ref)}
        >
          <IconFiles size={14} />
          <span className="page-bar-label">刷新文件树</span>
        </button>
        {source?.download && (
          <button
            className="page-bar-button collapsible"
            type="button"
            title={downloadLabel}
            aria-label={downloadLabel}
            disabled={downloading}
            onClick={() => void download()}
          >
            <IconDownload size={14} />
            <span className="page-bar-label">{downloadLabel}</span>
          </button>
        )}
        {dirty && content !== null && (
          <button
            className="page-bar-button collapsible"
            type="button"
            title="复制草稿"
            aria-label="复制草稿"
            onClick={() =>
              void copyTextToClipboard(content).then(
                () => setError('copy', null),
                () => setError('copy', '复制失败，请在源码中手动复制草稿'),
              )
            }
          >
            <IconClipboard size={14} />
            <span className="page-bar-label">复制草稿</span>
          </button>
        )}
        {writable && (
          <button
            className="page-bar-button page-bar-save-action"
            type="button"
            disabled={loading || !dirty}
            onClick={() => void save()}
          >
            保存
          </button>
        )}
      </>
    ),
    heading: (
      <span className="remote-file-heading page-bar-text">
        <strong>{tab.title}</strong>
        {status?.endpointName && <span> · {status.endpointName}</span>}
        <span className="remote-file-path"> · {remoteFile.path}</span>
      </span>
    ),
  }
  return (
    <FileBarContext.Provider value={fileBar}>
      <div className="remote-file-viewer">
        {standaloneBar && renderToolbar()}
        {loading && <div className="remote-file-state">正在读取远程文件…</div>}
        {draftError && <div role="alert">草稿未能写入本机，请先复制草稿或保存到远端。</div>}
        {errorSources.map(
          (from) =>
            errors[from] && (
              <div key={from} className="remote-file-state error" role="alert">
                {errors[from]}
              </div>
            ),
        )}
        {showPreview && preview && source && (
          <>
            {dirty && <div role="status">当前预览远程已保存版本，切换到源码可查看保留的草稿。</div>}
            <FilePreviewSurface
              filePath={remoteFile.path}
              tabId={tab.id}
              workspaceKey={workspaceRefKey(ref)}
              result={preview}
              remote={{
                openDocument: (path) =>
                  openRemoteFile(ref, path, remoteFile.viewOnly ? { viewOnly: true } : undefined),
                renderDrawing: (options) => source.drawing(remoteFile.path, options),
              }}
              openExternal={() => void download()}
            />
          </>
        )}
        {content !== null && !showPreview && (
          <>
            {!complete && !recovering && (
              <div role="status">
                {prefix
                  ? '只显示前 ' +
                    prefix.shown.toLocaleString() +
                    ' 字节，共 ' +
                    prefix.total.toLocaleString() +
                    ' 字节'
                  : '文件未读完'}{' '}
                · 已禁用执行和保存
              </div>
            )}
            {((format === 'kicad' && !kicad) ||
              remoteFile.path.toLowerCase().endsWith('.prjpcb')) && (
              <div role="status">缺少可验证的工程依赖，当前显示文件源码</div>
            )}
            {drawingPreview ? (
              <KicadDocumentPreview path={remoteFile.path} text={content} />
            ) : mode === 'markdown' && resources && writable ? (
              <ScopedMarkdownDocument
                remoteTabId={tab.id}
                renderToolbar={renderToolbar}
                title={tab.title}
                source={content}
                resources={resources}
                line={remoteFile.line}
                onChange={editText}
                disabled={loading}
                saveCheck={markdownSaveCheck}
                onSource={() => openAs(tab, 'source')}
              />
            ) : mode === 'markdown' ? (
              <ReadonlyMarkdownDocument
                remoteTabId={tab.id}
                line={remoteFile.line}
                renderToolbar={renderToolbar}
                title={tab.title}
                source={content}
                resources={resources ?? offlineResources}
                onSource={() => openAs(tab, 'source')}
              />
            ) : htmlPreview ? (
              <>
                {dirty && <div role="status">仅预览已保存版本。请先处理未保存的修改。</div>}
                <RemoteHtmlPreview
                  key={htmlRevision}
                  needsReload={htmlNeedsReload}
                  workspace={ref}
                  path={remoteFile.path}
                  text={savedContent}
                  onSource={() => openAs(tab, 'source')}
                />
              </>
            ) : format === 'markdown' ? (
              <Suspense
                fallback={
                  <>
                    {renderToolbar()}
                    <div role="status">正在加载 Markdown 源码…</div>
                  </>
                }
              >
                <MarkdownSourceView
                  renderToolbar={renderToolbar}
                  tabId={tab.id}
                  filePath={remoteFile.path}
                  content={content}
                  navigation={remoteFile}
                  disabled={loading}
                  onChange={editText}
                />
              </Suspense>
            ) : (
              <RemoteSource
                tabId={tab.id}
                renderToolbar={renderToolbar}
                title={tab.title}
                text={content}
                file={remoteFile}
                disabled={loading}
                onChange={editText}
              />
            )}
          </>
        )}
      </div>
    </FileBarContext.Provider>
  )
}
