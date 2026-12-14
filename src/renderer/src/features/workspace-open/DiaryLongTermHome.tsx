import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { MarkdownEditor } from '../../components/workbench/MarkdownEditor'
import { FoldedTabCreateActions } from '../../components/workbench/TabBar'
import { useEditorStore } from '../../stores/editor-store'
import { useFsStore } from '../../stores/fs-store'
import { removeTrashedTargets } from '../context-actions/domains/file-context-actions'
import { ipcMessage } from './DiaryImport'
import { askAi } from './diary-ai'
import {
  parseLongTermPlanCardSummary,
  planDisplayName,
  sortLongTermPlanEntries,
  validateLongTermPlanName,
  type LongTermPlanCardSummary,
} from './diary-long-term-plan'
import {
  createLongTermPlanFile,
  jumpToDiaryDate,
  listLongTermPlanFiles,
} from './diary-record-capture'
import { useDiaryNavigation } from './personal-diary-navigation'
import './diary-long-term-home.css'

interface LongTermPlanCardData {
  name: string
  title: string
  path: string
  summary: LongTermPlanCardSummary | null
  readError: string | null
}

interface DiaryLongTermHomeProps {
  workspace: string
  planDirectory: string
}

function PlusIcon(): React.ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
}

function ChevronLeftIcon(): React.ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M10 3.5 5.5 8l4.5 4.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function DiaryLongTermHome({
  workspace,
  planDirectory,
}: DiaryLongTermHomeProps): React.ReactElement {
  const openPlanPath = useDiaryNavigation((state) => state.openPlanByWorkspace[workspace] ?? null)
  const setOpenPlan = useDiaryNavigation((state) => state.setOpenPlan)

  const longTermDir = `${workspace}/${planDirectory}/长期`
  const [cards, setCards] = useState<LongTermPlanCardData[] | null>(null)
  const [dirError, setDirError] = useState('')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)

  // Overview create states (topbar inline bar when plans exist; inline form in empty state).
  const [topbarCreating, setTopbarCreating] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createError, setCreateError] = useState('')
  const topbarCreateInputRef = useRef<HTMLInputElement | null>(null)

  // Detail rename / delete states.
  const [detailAction, setDetailAction] = useState<'' | 'rename' | 'delete'>('')
  const [detailInput, setDetailInput] = useState('')
  const [detailError, setDetailError] = useState('')
  const [actionTargetPath, setActionTargetPath] = useState('')
  const detailInputRef = useRef<HTMLInputElement | null>(null)

  // Tracks a plan created in this session so MarkdownEditor places the initial caret under `## 计划`
  // synchronously during hydration (no polling timer).
  const [justCreatedPath, setJustCreatedPath] = useState<string | null>(null)

  const loadPlanCards = useCallback(async (): Promise<LongTermPlanCardData[]> => {
    const files = await listLongTermPlanFiles(longTermDir)
    return Promise.all(
      files.map(async (file): Promise<LongTermPlanCardData> => {
        const title = planDisplayName(file.name)
        try {
          const openSession = useEditorStore.getState().files[file.path]
          const content =
            openSession && !openSession.loading && openSession.dirty
              ? openSession.currentContent
              : (await window.cclinkStudio.fs.readTextDocument(file.path)).content
          return {
            name: file.name,
            title,
            path: file.path,
            summary: parseLongTermPlanCardSummary(content),
            readError: null,
          }
        } catch (readErr) {
          return {
            name: file.name,
            title,
            path: file.path,
            summary: null,
            readError: ipcMessage(readErr),
          }
        }
      }),
    )
  }, [longTermDir])

  useEffect(() => {
    let alive = true
    setDirError('')

    void loadPlanCards()
      .then((loaded) => {
        if (!alive) return
        setCards(loaded)
        if (
          openPlanPath &&
          !loaded.some((item) => item.path === openPlanPath) &&
          !useEditorStore.getState().files[openPlanPath]?.dirty
        ) {
          setOpenPlan(workspace, null)
        }
      })
      .catch((error) => {
        if (alive) setDirError(ipcMessage(error))
      })

    return () => {
      alive = false
    }
  }, [loadPlanCards, openPlanPath, revision, setOpenPlan, workspace])

  // Watch workspace plan directory so external additions/edits/deletions auto-refresh cards.
  // MarkdownEditor already watches its own directory and reconciles `openPlanPath`, so we do not
  // call `checkExternalChange(openPlanPath)` a second time here.
  useEffect(() => {
    let alive = true
    let timer: number | undefined
    const planRoot = `${workspace}/${planDirectory}`
    const stopPromise = window.cclinkStudio.fs.watchDir(workspace, (event) => {
      if (!alive) return
      if (event.filePath !== planRoot && !event.filePath.startsWith(`${planRoot}/`)) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!alive) return
        setRevision((value) => value + 1)
      }, 100)
    })
    void stopPromise.catch(() => undefined)

    return () => {
      alive = false
      window.clearTimeout(timer)
      void stopPromise.then(
        (unsubscribe) => unsubscribe(),
        () => undefined,
      )
    }
  }, [planDirectory, workspace])

  // Flush dirty editor immediately if the user navigates away from Home (unmounting this view).
  useEffect(() => {
    if (!openPlanPath) return
    const targetPath = openPlanPath
    return () => {
      const session = useEditorStore.getState().files[targetPath]
      if (session?.dirty && session.externalContent === undefined) {
        void useEditorStore
          .getState()
          .saveFile(targetPath)
          .catch((error) => {
            useToastStore.getState().show(ipcMessage(error), 'error')
          })
      }
    }
  }, [openPlanPath])

  // Focus before paint: a delayed focus lets a fast Enter hit the toggle button again.
  useLayoutEffect(() => {
    if (topbarCreating) topbarCreateInputRef.current?.focus()
  }, [topbarCreating])

  useLayoutEffect(() => {
    if (detailAction !== 'rename') return
    detailInputRef.current?.focus()
    detailInputRef.current?.select()
  }, [detailAction])

  const flushPlanBeforeLeave = useCallback(async (planPath: string | null): Promise<boolean> => {
    if (!planPath) return true
    const session = useEditorStore.getState().files[planPath]
    if (!session) return true
    if (session.externalContent !== undefined) {
      useToastStore.getState().show('请先处理当前长期计划的外部修改冲突', 'error')
      return false
    }
    if (!session.dirty) return true
    try {
      const result = await useEditorStore.getState().saveFile(planPath)
      if (result !== 'saved') {
        useToastStore
          .getState()
          .show(
            result === 'conflict'
              ? '保存时发现文件已被外部修改，请先处理冲突'
              : '当前长期计划尚未完成保存',
            'error',
          )
        return false
      }
      return true
    } catch (saveError) {
      useToastStore.getState().show(ipcMessage(saveError), 'error')
      return false
    }
  }, [])

  /**
   * Synchronizes the in-memory card summary for `planPath` BEFORE switching back to the overview
   * so the first rendered overview frame already displays the latest saved content without a
   * stale-card flash.
   */
  const syncCardSummaryBeforeSwitch = useCallback(
    async (planPath: string | null): Promise<void> => {
      if (!planPath) return
      const session = useEditorStore.getState().files[planPath]
      let latestContent = session && !session.loading ? session.currentContent : null
      if (latestContent === null) {
        try {
          latestContent = (await window.cclinkStudio.fs.readTextDocument(planPath)).content
        } catch {
          latestContent = null
        }
      }
      if (latestContent === null) return
      const nextSummary = parseLongTermPlanCardSummary(latestContent)
      setCards((prev) =>
        prev
          ? prev.map((card) =>
              card.path === planPath ? { ...card, summary: nextSummary, readError: null } : card,
            )
          : prev,
      )
    },
    [],
  )

  const list = cards ?? []
  const activePlan = openPlanPath ? (list.find((item) => item.path === openPlanPath) ?? null) : null

  const handleCreatePlan = async (rawName: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setCreateError('')
    try {
      const created = await createLongTermPlanFile({
        workspacePath: workspace,
        planDirectory,
        rawName,
        existingFileNames: list.map((item) => item.name),
      })
      const newCard: LongTermPlanCardData = {
        name: created.fileName,
        title: created.title,
        path: created.filePath,
        summary: parseLongTermPlanCardSummary(created.content),
        readError: null,
      }
      setCards((prev) =>
        sortLongTermPlanEntries([
          ...(prev ?? []).filter((item) => item.path !== created.filePath),
          newCard,
        ]),
      )
      setCreateName('')
      setTopbarCreating(false)
      setDetailAction('')
      setJustCreatedPath(created.filePath)
      setOpenPlan(workspace, created.filePath)
      setRevision((value) => value + 1)
    } catch (err) {
      setCreateError(ipcMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleOpenCard = (planPath: string): void => {
    setDetailAction('')
    setDetailError('')
    setTopbarCreating(false)
    setJustCreatedPath(null)
    setOpenPlan(workspace, planPath)
  }

  const handleBackToOverview = async (): Promise<void> => {
    const leavingPath = openPlanPath
    if (!(await flushPlanBeforeLeave(leavingPath))) return
    await syncCardSummaryBeforeSwitch(leavingPath)
    setDetailAction('')
    setDetailError('')
    setJustCreatedPath(null)
    setOpenPlan(workspace, null)
    setRevision((value) => value + 1)
  }

  const handleSwitchPlan = async (nextPath: string): Promise<void> => {
    if (nextPath === openPlanPath) return
    const leavingPath = openPlanPath
    if (!(await flushPlanBeforeLeave(leavingPath))) return
    await syncCardSummaryBeforeSwitch(leavingPath)
    setDetailAction('')
    setDetailError('')
    setJustCreatedPath(null)
    setOpenPlan(workspace, nextPath)
    setRevision((value) => value + 1)
  }

  const handleInlineDateClick = async (date: string): Promise<void> => {
    const leavingPath = openPlanPath
    if (!(await flushPlanBeforeLeave(leavingPath))) return
    await syncCardSummaryBeforeSwitch(leavingPath)
    jumpToDiaryDate(date)
  }

  const handleConfirmRename = async (): Promise<void> => {
    if (busy || !activePlan) return
    if (activePlan.path !== actionTargetPath) {
      setDetailError('目标文件已变化，请重新操作')
      return
    }
    setBusy(true)
    setDetailError('')
    try {
      const nextFileName = validateLongTermPlanName(
        detailInput,
        list.map((item) => item.name),
        activePlan.name,
      )
      if (nextFileName === activePlan.name) {
        setDetailAction('')
        return
      }
      if (!(await flushPlanBeforeLeave(activePlan.path))) return
      const nextPath = `${longTermDir}/${nextFileName}`
      const existingOnDisk = await window.cclinkStudio.fs.stat(nextPath).catch(() => null)
      if (existingOnDisk && nextFileName.toLowerCase() !== activePlan.name.toLowerCase()) {
        throw new Error(`已存在同名长期计划「${planDisplayName(nextFileName)}」`)
      }
      const renamed = await useFsStore.getState().confirmRename(activePlan.path, nextFileName)
      if (!renamed) {
        throw new Error('重命名失败，请检查名称是否冲突')
      }
      const nextTitle = planDisplayName(nextFileName)
      setCards((prev) =>
        prev
          ? sortLongTermPlanEntries(
              prev.map((card) =>
                card.path === activePlan.path
                  ? { ...card, name: nextFileName, title: nextTitle, path: nextPath }
                  : card,
              ),
            )
          : prev,
      )
      setDetailAction('')
      setJustCreatedPath(null)
      setOpenPlan(workspace, nextPath)
      setRevision((value) => value + 1)
    } catch (err) {
      setDetailError(ipcMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleConfirmDelete = async (): Promise<void> => {
    if (busy || !activePlan) return
    if (activePlan.path !== actionTargetPath) {
      setDetailError('目标文件已变化，请重新操作')
      return
    }
    setBusy(true)
    setDetailError('')
    try {
      if (!(await flushPlanBeforeLeave(activePlan.path))) return
      const deletedPath = activePlan.path
      const result = await window.cclinkStudio.fs.trashMarkdownDocument({
        workspacePath: workspace,
        documentPath: deletedPath,
        includeAssets: false,
      })
      removeTrashedTargets(result.trashedPaths)
      if (result.failedPaths.length > 0) {
        throw new Error('移入废纸篓失败')
      }
      setCards((prev) => (prev ? prev.filter((card) => card.path !== deletedPath) : prev))
      setDetailAction('')
      setJustCreatedPath(null)
      setOpenPlan(workspace, null)
      setRevision((value) => value + 1)
    } catch (err) {
      setDetailError(ipcMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (activePlan) {
    const relativePath = activePlan.path.startsWith(`${workspace}/`)
      ? activePlan.path.slice(workspace.length + 1)
      : activePlan.path

    return (
      <div className="diary-long-term-home" data-view="detail">
        <header className="plan-detail-topbar">
          <div className="plan-detail-nav">
            <button
              type="button"
              className="back-home-btn"
              disabled={busy}
              onClick={() => void handleBackToOverview()}
            >
              <ChevronLeftIcon />
              <span>主页</span>
            </button>
            <span className="plan-nav-sep" aria-hidden="true" />
            <div className="plan-switcher" role="tablist" aria-label="长期计划切换">
              {list.map((plan) => {
                const selected = plan.path === activePlan.path
                return (
                  <button
                    key={plan.path}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    disabled={busy}
                    className={`plan-switch-tab${selected ? ' active' : ''}`}
                    onClick={() => void handleSwitchPlan(plan.path)}
                  >
                    {plan.title}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="plan-detail-actions">
            <button
              type="button"
              className="btn-weak"
              disabled={busy}
              onClick={() => askAi(`调整计划 ${relativePath}：`)}
            >
              让 AI 调整
            </button>
            <button
              type="button"
              className={`btn-weak${detailAction === 'rename' ? ' active' : ''}`}
              disabled={busy}
              onClick={() => {
                if (detailAction === 'rename') {
                  setDetailAction('')
                  setDetailError('')
                  return
                }
                setDetailInput(activePlan.title)
                setActionTargetPath(activePlan.path)
                setDetailError('')
                setDetailAction('rename')
              }}
            >
              重命名
            </button>
            <button
              type="button"
              className={`btn-weak${detailAction === 'delete' ? ' active' : ''}`}
              disabled={busy}
              onClick={() => {
                if (detailAction === 'delete') {
                  setDetailAction('')
                  setDetailError('')
                  return
                }
                setActionTargetPath(activePlan.path)
                setDetailError('')
                setDetailAction('delete')
              }}
            >
              删除
            </button>
            <FoldedTabCreateActions />
          </div>
        </header>

        {detailAction === 'rename' && (
          <form
            className="home-inline-bar detail"
            onSubmit={(event) => {
              event.preventDefault()
              void handleConfirmRename()
            }}
          >
            <input
              ref={detailInputRef}
              className="home-input compact"
              type="text"
              aria-label="计划名称"
              placeholder="长期计划名称"
              value={detailInput}
              disabled={busy}
              onChange={(event) => {
                setDetailInput(event.target.value)
                if (detailError) setDetailError('')
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setDetailAction('')
                  setDetailError('')
                }
              }}
            />
            <button type="submit" className="btn-weak primary" disabled={busy}>
              确认
            </button>
            <button
              type="button"
              className="btn-weak"
              disabled={busy}
              onClick={() => {
                setDetailAction('')
                setDetailError('')
              }}
            >
              取消
            </button>
            {detailError && (
              <span role="alert" className="home-inline-error">
                {detailError}
              </span>
            )}
          </form>
        )}

        {detailAction === 'delete' && (
          <div className="home-inline-bar detail" role="region" aria-label="确认删除长期计划">
            <p>将「{activePlan.name}」移入废纸篓？</p>
            <button
              type="button"
              className="btn-weak danger"
              disabled={busy}
              onClick={() => void handleConfirmDelete()}
            >
              确认删除
            </button>
            <button
              type="button"
              className="btn-weak"
              disabled={busy}
              onClick={() => {
                setDetailAction('')
                setDetailError('')
              }}
            >
              取消
            </button>
            {detailError && (
              <span role="alert" className="home-inline-error">
                {detailError}
              </span>
            )}
          </div>
        )}

        <div className="diary-today-editor plan-detail-editor" data-file={activePlan.name}>
          <MarkdownEditor
            key={activePlan.path}
            filePath={activePlan.path}
            tabId={`long-plan:${activePlan.path}`}
            compact
            toolbarLead={<span className="plan-toolbar-lead-empty" />}
            initialFocusHeading={justCreatedPath === activePlan.path ? '计划' : undefined}
            onInitialFocusApplied={() => setJustCreatedPath(null)}
            onRecordDateClick={(date) => void handleInlineDateClick(date)}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="diary-long-term-home" data-view="overview">
      <header className="home-topbar">
        <h2>主页</h2>
        <div className="home-topbar-right">
          {list.length > 0 && (
            <button
              type="button"
              className="btn-quiet"
              disabled={busy}
              onClick={() => {
                setTopbarCreating((prev) => !prev)
                setCreateName('')
                setCreateError('')
              }}
            >
              <PlusIcon />
              <span>新建长期计划</span>
            </button>
          )}
          <FoldedTabCreateActions />
        </div>
      </header>

      {topbarCreating && list.length > 0 && (
        <form
          className="home-inline-bar"
          onSubmit={(event) => {
            event.preventDefault()
            void handleCreatePlan(createName)
          }}
        >
          <input
            ref={topbarCreateInputRef}
            className="home-input compact"
            type="text"
            aria-label="长期计划名称"
            value={createName}
            disabled={busy}
            placeholder="输入名称，如：工作计划、人生计划、职业计划、商业计划"
            onChange={(event) => {
              setCreateName(event.target.value)
              if (createError) setCreateError('')
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Escape') {
                event.preventDefault()
                setTopbarCreating(false)
                setCreateName('')
                setCreateError('')
              }
            }}
          />
          <button type="submit" className="btn-quiet primary" disabled={busy}>
            创建
          </button>
          <button
            type="button"
            className="btn-quiet"
            disabled={busy}
            onClick={() => {
              setTopbarCreating(false)
              setCreateName('')
              setCreateError('')
            }}
          >
            取消
          </button>
          {createError && (
            <span role="alert" className="home-inline-error">
              {createError}
            </span>
          )}
        </form>
      )}

      {dirError ? (
        <p role="alert" className="home-loading-note">
          {dirError}
        </p>
      ) : cards === null ? (
        <p role="status" className="home-loading-note">
          正在读取长期计划…
        </p>
      ) : list.length === 0 ? (
        <div className="home-empty-wrap">
          <h3 className="home-empty-title">还没有长期计划</h3>
          <p className="home-empty-desc">
            把工作计划、人生计划、职业计划、商业计划等长期计划，以及关键思考决断和重要进展留在这里。
          </p>
          <p className="home-empty-note">
            每份长期计划保存为一份独立的 Markdown 文件；点击新建前不会在磁盘生成任何文件。
          </p>
          <form
            className="home-empty-form"
            onSubmit={(event) => {
              event.preventDefault()
              void handleCreatePlan(createName)
            }}
          >
            <input
              className="home-input"
              type="text"
              aria-label="长期计划名称"
              value={createName}
              disabled={busy}
              placeholder="输入名称，如：工作计划、人生计划、职业计划、商业计划"
              onChange={(event) => {
                setCreateName(event.target.value)
                if (createError) setCreateError('')
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Escape') {
                  setCreateName('')
                  setCreateError('')
                }
              }}
            />
            <button type="submit" className="btn-quiet" disabled={busy}>
              <PlusIcon />
              <span>新建长期计划</span>
            </button>
          </form>
          {createError && (
            <p role="alert" className="home-inline-error">
              {createError}
            </p>
          )}
        </div>
      ) : (
        <div className="home-grid-wrap">
          <div className="plan-grid">
            {list.map((card) => {
              const summary = card.summary
              return (
                <article
                  key={card.path}
                  className="plan-card"
                  tabIndex={0}
                  aria-label={card.title}
                  onClick={() => handleOpenCard(card.path)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return
                    if (event.target !== event.currentTarget) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      handleOpenCard(card.path)
                    }
                  }}
                >
                  <h3 className="plan-card-title">{card.title}</h3>

                  {card.readError ? (
                    <p role="alert" className="plan-card-error">
                      读取失败：{card.readError}
                    </p>
                  ) : !summary || summary.isEmpty ? (
                    <p className="plan-card-empty-hint">尚未填写内容，点击开始写</p>
                  ) : summary.allDoingCompleted ? (
                    <p className="plan-card-empty-hint">正在做的事都已完成</p>
                  ) : (
                    <>
                      {summary.planLines.length > 0 && (
                        <div className="plan-card-plan">
                          {summary.planLines.map((line, index) => (
                            <p key={index}>{line}</p>
                          ))}
                        </div>
                      )}

                      {summary.doingItems.length > 0 && (
                        <div className="plan-card-doing">
                          <div className="plan-card-subhead">正在做</div>
                          {summary.doingItems.map((item, index) => (
                            <div key={index} className="doing-line">
                              {item.checkbox && <span className="task-box" aria-hidden="true" />}
                              <span className="txt">{item.text}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {summary.records.length > 0 && (
                        <div className="plan-card-records">
                          <div className="plan-card-subhead">记录</div>
                          {summary.records.map((record, index) => (
                            <div key={`${record.date}-${index}`} className="record-line">
                              <button
                                type="button"
                                className="record-date"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  jumpToDiaryDate(record.date)
                                }}
                              >
                                {record.date}
                              </button>
                              <span className="record-snippet">{record.snippet}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </article>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
