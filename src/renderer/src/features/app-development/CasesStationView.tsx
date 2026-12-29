import { productMenuEvents } from '../context-actions/app-development-context-surface'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  PRODUCT_CASE_SITUATIONS,
  PRODUCT_CASE_UNASSIGNED,
  PRODUCT_CASE_VERIFY_TYPES,
  type ProductCaseBlock,
  type ProductCaseCell,
  type ProductCaseItem,
  type ProductCaseSituation,
  type ProductCaseVerify,
  type ProductCasesActionInput,
  type ProductCasesResult,
  type ProductCasesSnapshot,
  type ProductNode,
} from '@shared/app-development'
import type { ProductActionFeedback } from './AppDevelopmentViews'

export interface CasesStationViewProps {
  feature: ProductNode
  screens: ProductNode[]
  reloadToken: number
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  onReadCases?: (featurePath: string) => Promise<ProductCasesSnapshot | null>
  onCasesAction?: (input: ProductCasesActionInput) => Promise<ProductCasesResult | null>
  onClearFeedback?: () => void
  onOpenScreen: (screen: ProductNode) => void
}

interface CaseFormState {
  mode: 'create' | 'edit'
  caseId?: string
  screenId: string
  situation: ProductCaseSituation
  round: 1 | 2
  verify: ProductCaseVerify
  name: string
  given: string
  when: string
  then: string
  materialsText: string
  baseDigest: string
}

function cellLabel(cell: ProductCaseCell): string {
  if (cell.state === 'question') return '需你定'
  if (cell.count > 0) return `${cell.count} 条`
  if (cell.gap.trim()) return '不适用'
  return '缺格'
}

function blockStatusLabel(block: ProductCaseBlock): {
  text: string
  tone: 'done' | 'warn' | 'muted'
} {
  if (block.confirmed) return { text: '✓ 已确认', tone: 'done' }
  if (!block.designConfirmed) return { text: '先定设计', tone: 'warn' }
  if (block.changed) return { text: '待同步', tone: 'warn' }
  if (block.missing > 0 && block.confirmReason.includes('缺用例')) {
    return { text: `缺 ${block.missing} 格`, tone: 'warn' }
  }
  if (block.confirmReason) return { text: block.confirmReason, tone: 'warn' }
  return { text: '待确认', tone: 'muted' }
}

export function CasesStationView({
  feature,
  screens,
  reloadToken,
  actionBusy,
  actionFeedback,
  onReadCases,
  onCasesAction,
  onClearFeedback,
  onOpenScreen,
}: CasesStationViewProps): ReactElement {
  const [data, setData] = useState<ProductCasesSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selectedScreenId, setSelectedScreenId] = useState<string | null>(null)
  const [selectedSituation, setSelectedSituation] = useState<ProductCaseSituation | null>(null)
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null)
  const [roundFilter, setRoundFilter] = useState<'all' | '1' | '2'>('all')
  const [verifyFilter, setVerifyFilter] = useState<'all' | ProductCaseVerify>('all')
  const [gapEditorOpen, setGapEditorOpen] = useState(false)
  const [gapReasonDraft, setGapReasonDraft] = useState('')
  const [gapEditorDigest, setGapEditorDigest] = useState('')
  const [caseForm, setCaseForm] = useState<CaseFormState | null>(null)
  const [opinionCaseId, setOpinionCaseId] = useState<string | null>(null)
  const [opinionNote, setOpinionNote] = useState('')
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null)
  const [deleteTargetDigest, setDeleteTargetDigest] = useState('')
  const [deleteEmptyMode, setDeleteEmptyMode] = useState<'later' | 'gap'>('later')
  const [deleteGapReason, setDeleteGapReason] = useState('')
  const [authorNoteOpen, setAuthorNoteOpen] = useState(false)
  const [authorNote, setAuthorNote] = useState('')
  const requestSeqRef = useRef(0)

  const screenNodeById = useMemo(() => {
    const map = new Map<string, ProductNode>()
    for (const s of screens) {
      if (s.id) map.set(s.id, s)
    }
    return map
  }, [screens])

  const loadCases = useCallback(async () => {
    if (!onReadCases) {
      setLoading(false)
      return
    }
    const seq = ++requestSeqRef.current
    setLoading(true)
    setLoadError('')
    try {
      const result = await onReadCases(feature.path)
      if (requestSeqRef.current !== seq) return
      if (result) {
        setData(result)
      } else {
        setLoadError('无法读取当前功能的用例覆盖数据')
      }
    } catch (error) {
      if (requestSeqRef.current !== seq) return
      setLoadError(error instanceof Error ? error.message : '读取用例覆盖失败')
    } finally {
      if (requestSeqRef.current === seq) setLoading(false)
    }
  }, [feature.path, onReadCases])

  useEffect(() => {
    void loadCases()
  }, [loadCases, reloadToken])

  useEffect(() => {
    setSelectedScreenId(null)
    setSelectedSituation(null)
    setSelectedCaseId(null)
    setGapEditorOpen(false)
    setGapReasonDraft('')
    setCaseForm(null)
    setOpinionCaseId(null)
    setOpinionNote('')
    setDeleteTargetId(null)
    setDeleteGapReason('')
    setAuthorNoteOpen(false)
    setAuthorNote('')
  }, [feature.key])

  const blockById = useMemo(() => {
    const map = new Map<string, ProductCaseBlock>()
    for (const block of data?.blocks ?? []) {
      map.set(block.screenId, block)
    }
    return map
  }, [data])

  const selectedBlock = selectedScreenId ? (blockById.get(selectedScreenId) ?? null) : null
  const selectedCell =
    selectedBlock && selectedSituation
      ? (selectedBlock.cells.find((c) => c.situation === selectedSituation) ?? null)
      : null

  const filteredCases = useMemo(() => {
    const all = data?.cases ?? []
    return all.filter((item) => {
      if (selectedScreenId && item.screen !== selectedScreenId) return false
      if (selectedSituation && item.type !== selectedSituation) return false
      if (roundFilter !== 'all' && String(item.round) !== roundFilter) return false
      if (verifyFilter !== 'all' && item.verify !== verifyFilter) return false
      return true
    })
  }, [data, selectedScreenId, selectedSituation, roundFilter, verifyFilter])

  const activeCase: ProductCaseItem | null = useMemo(() => {
    if (filteredCases.length === 0) return null
    return filteredCases.find((c) => c.id === selectedCaseId) ?? filteredCases[0]
  }, [filteredCases, selectedCaseId])

  const canMutate = Boolean(onCasesAction)

  const runAction = async (
    payload: ProductCasesActionInput,
  ): Promise<ProductCasesResult | null> => {
    if (!onCasesAction || actionBusy) return null
    return onCasesAction(payload)
  }

  const handleSelectCell = (screenId: string, situation: ProductCaseSituation): void => {
    setSelectedScreenId(screenId)
    setSelectedSituation(situation)
    setSelectedCaseId(null)
    setGapEditorOpen(false)
    setCaseForm(null)
    setDeleteTargetId(null)
    setOpinionCaseId(null)
    const block = blockById.get(screenId)
    const cell = block?.cells.find((c) => c.situation === situation)
    setGapReasonDraft(cell?.gap ?? '')
  }

  const handleSelectRow = (screenId: string): void => {
    setSelectedScreenId(screenId)
    setSelectedSituation(null)
    setSelectedCaseId(null)
    setGapEditorOpen(false)
    setCaseForm(null)
    setDeleteTargetId(null)
    setOpinionCaseId(null)
  }

  const handleClearFilter = (): void => {
    setSelectedScreenId(null)
    setSelectedSituation(null)
    setRoundFilter('all')
    setVerifyFilter('all')
    setGapEditorOpen(false)
    setCaseForm(null)
  }

  const openCreateForm = (screenId?: string, situation?: ProductCaseSituation): void => {
    const defaultScreen =
      screenId ?? selectedScreenId ?? data?.blocks[0]?.screenId ?? PRODUCT_CASE_UNASSIGNED
    const defaultSituation = situation ?? selectedSituation ?? PRODUCT_CASE_SITUATIONS[0]
    const baseDigest = blockById.get(defaultScreen)?.digest ?? 'new-unassigned-block'
    setGapEditorOpen(false)
    setDeleteTargetId(null)
    setOpinionCaseId(null)
    setCaseForm({
      mode: 'create',
      screenId: defaultScreen,
      situation: defaultSituation,
      round: 1,
      verify: '机器',
      name: '',
      given: '',
      when: '',
      then: '',
      materialsText: '',
      baseDigest,
    })
  }

  const openEditForm = (item: ProductCaseItem): void => {
    const baseDigest = blockById.get(item.screen)?.digest ?? ''
    setGapEditorOpen(false)
    setDeleteTargetId(null)
    setOpinionCaseId(null)
    setCaseForm({
      mode: 'edit',
      caseId: item.id,
      screenId: item.screen,
      situation: item.type,
      round: item.round === 2 ? 2 : 1,
      verify: item.verify,
      name: item.name,
      given: item.given,
      when: item.when,
      then: item.then,
      materialsText: item.materials?.join('、') ?? '',
      baseDigest,
    })
  }

  const handleSaveCase = async (): Promise<void> => {
    if (!caseForm || !data) return
    const expectedDigest =
      caseForm.baseDigest || blockById.get(caseForm.screenId)?.digest || 'new-unassigned-block'
    const materials = caseForm.materialsText
      .split(/[、,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const res = await runAction({
      action: 'saveCase',
      featurePath: feature.path,
      ...(caseForm.mode === 'edit' && caseForm.caseId ? { caseId: caseForm.caseId } : {}),
      screenId: caseForm.screenId,
      situation: caseForm.situation,
      round: caseForm.round,
      verify: caseForm.verify,
      name: caseForm.name.trim(),
      given: caseForm.given.trim(),
      when: caseForm.when.trim(),
      then: caseForm.then.trim(),
      ...(materials.length > 0 ? { materials } : {}),
      expectedDigest,
    })
    if (res?.ok) {
      setCaseForm(null)
      setSelectedScreenId(caseForm.screenId)
      setSelectedSituation(caseForm.situation)
      if (res.caseId) setSelectedCaseId(res.caseId)
    }
  }

  const handleSaveGap = async (): Promise<void> => {
    if (!selectedBlock || !selectedSituation || !gapReasonDraft.trim()) return
    const res = await runAction({
      action: 'setGap',
      featurePath: feature.path,
      screenId: selectedBlock.screenId,
      situation: selectedSituation,
      reason: gapReasonDraft.trim(),
      expectedDigest: gapEditorDigest || selectedBlock.digest,
    })
    if (res?.ok) {
      setGapEditorOpen(false)
    }
  }

  const handleClearGap = async (): Promise<void> => {
    if (!selectedBlock || !selectedSituation) return
    await runAction({
      action: 'clearGap',
      featurePath: feature.path,
      screenId: selectedBlock.screenId,
      situation: selectedSituation,
      expectedDigest: selectedBlock.digest,
    })
    setGapReasonDraft('')
    setGapEditorOpen(false)
  }

  const handleConfirmBlock = async (block: ProductCaseBlock): Promise<void> => {
    await runAction({
      action: 'confirmBlock',
      featurePath: feature.path,
      screenId: block.screenId,
      expectedDigest: block.digest,
    })
  }

  const handleWithdrawBlock = async (block: ProductCaseBlock): Promise<void> => {
    await runAction({
      action: 'withdrawConfirm',
      featurePath: feature.path,
      screenId: block.screenId,
      expectedDigest: block.digest,
    })
  }

  const handleConfirmAll = async (): Promise<void> => {
    if (!data || !data.canConfirmAll) return
    const screensDigest: Record<string, string> = {}
    for (const block of data.blocks) {
      screensDigest[block.screenId] = block.digest
    }
    await runAction({
      action: 'confirmAll',
      featurePath: feature.path,
      screens: screensDigest,
    })
  }

  const handleDeleteConfirm = async (item: ProductCaseItem): Promise<void> => {
    const block = blockById.get(item.screen)
    if (!block) return
    const cell = block.cells.find((c) => c.situation === item.type)
    const isLast = (cell?.count ?? 0) === 1
    const res = await runAction({
      action: 'deleteCase',
      featurePath: feature.path,
      caseId: item.id,
      screenId: item.screen,
      expectedDigest: deleteTargetDigest || block.digest,
      emptyMode: isLast ? deleteEmptyMode : 'keep',
      ...(isLast && deleteEmptyMode === 'gap' ? { gapReason: deleteGapReason.trim() } : {}),
    })
    if (res?.ok) {
      setDeleteTargetId(null)
      setDeleteGapReason('')
      setSelectedCaseId(null)
    }
  }

  const handleSubmitOpinion = async (item: ProductCaseItem): Promise<void> => {
    const block = blockById.get(item.screen)
    if (!block || !opinionNote.trim()) return
    const res = await runAction({
      action: 'author',
      featurePath: feature.path,
      mode: 'opinion',
      screenId: item.screen,
      caseId: item.id,
      note: opinionNote.trim(),
      expectedDigest: block.digest,
    })
    if (res?.ok) {
      setOpinionCaseId(null)
      setOpinionNote('')
    }
  }

  if (loading && !data) {
    return (
      <div className="appdev-station-panel">
        <div className="appdev-loading" role="status">
          <span className="appdev-spinner" aria-hidden="true" />
          <span>正在读取 ③ 写用例覆盖表…</span>
        </div>
      </div>
    )
  }

  if (loadError && !data) {
    return (
      <div className="appdev-station-panel">
        <div className="appdev-banner is-error" role="status">
          {loadError}
        </div>
        <div>
          <button type="button" className="appdev-button" onClick={() => void loadCases()}>
            重新读取
          </button>
        </div>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="appdev-station-panel">
        <div className="appdev-station-banner">当前无法读取用例覆盖数据，请刷新后重试。</div>
      </div>
    )
  }

  const staleBlocksCount = data.blocks.filter((b) => b.changed).length
  const heroTone = data.stationPassed
    ? 'is-done'
    : data.allCasesConfirmed
      ? 'is-done'
      : data.missingCells > 0 || staleBlocksCount > 0 || data.questions.length > 0
        ? 'is-warn'
        : 'is-ready'
  const heroHeading = data.stationPassed
    ? `✓ 已确认全部 ${data.totalBlocks} 个画面块（共 ${data.totalCases} 条用例），可进入 ④ 迭代与验收`
    : data.allCasesConfirmed
      ? `✓ 已预确认全部 ${data.totalBlocks} 个画面块（② 开发完成后自动通过第 3 站）`
      : staleBlocksCount > 0
        ? `设计已改 · ${staleBlocksCount} 个画面待同步用例`
        : data.questions.length > 0
          ? `需你定 · ${data.questions.length} 个用例前置问题`
          : data.missingCells > 0
            ? data.totalCases > 0
              ? `已有 ${data.totalCases} 条用例，还有 ${data.missingCells} 格缺用例`
              : `尚未生成用例，共 ${data.missingCells} 格待覆盖`
            : data.totalCases > 0
              ? `全部 ${data.totalCells} 格已齐（覆盖 ${data.coveredCells} 格 · 不适用 ${data.naCells} 格），待确认`
              : '请先为本功能编写用例'

  const primaryAiMode: 'missing' | 'sync' | 'write' =
    staleBlocksCount > 0 ? 'sync' : data.missingCells > 0 ? 'missing' : 'write'
  const primaryAiLabel =
    primaryAiMode === 'sync'
      ? `让 AI 同步 ${staleBlocksCount} 个画面`
      : primaryAiMode === 'missing'
        ? `让 AI 补齐缺格（${data.missingCells} 格）`
        : data.totalCases > 0
          ? '让 AI 按定稿重审 / 补写'
          : '让 AI 写用例'

  const hasUnassignedBlock = data.blocks.some((b) => b.isUnassigned)

  return (
    <div className="appdev-station-panel">
      {actionFeedback && (
        <div
          className={`appdev-feedback${actionFeedback.tone === 'error' ? ' is-error' : ' is-ok'}`}
          role="status"
        >
          <span>{actionFeedback.text}</span>
          {onClearFeedback && (
            <button type="button" className="appdev-link" onClick={onClearFeedback}>
              知道了
            </button>
          )}
        </div>
      )}

      {loadError && (
        <div className="appdev-banner is-error" role="status">
          刷新用例覆盖失败：{loadError}（当前展示的是上次读取结果）
        </div>
      )}

      {data.issues.length > 0 && (
        <div className="appdev-banner is-error" role="status">
          用例资料发现 {data.issues.length} 处异常：{data.issues.join('；')}
        </div>
      )}

      <section className={`appdev-cases-hero ${heroTone}`} aria-label="③ 写用例进度总览">
        <div className="appdev-cases-hero-copy">
          <span className="appdev-cases-kicker">
            第 3 站 · 写用例{data.authoringStatus ? `（${data.authoringStatus}）` : ''}
          </span>
          <h2>{heroHeading}</h2>
          {data.authoringMessage && <p>{data.authoringMessage}</p>}
          {!data.allCasesConfirmed && data.confirmAllReason && (
            <p className="appdev-cases-subnote">当前阻塞：{data.confirmAllReason}</p>
          )}
          {!data.developmentDone && (
            <p className="appdev-cases-subnote">
              支持与 ② 开发并行提前写用例并预确认；② 开发完成后自动放行进入 ④ 迭代与验收。
            </p>
          )}
        </div>
        <div className="appdev-cases-hero-actions">
          {(() => {
            const firstUnconfirmedDesign = data.blocks.find(
              (b) => !b.isUnassigned && !b.designConfirmed,
            )
            const unconfirmedScreenNode = firstUnconfirmedDesign
              ? screenNodeById.get(firstUnconfirmedDesign.screenId)
              : undefined
            return unconfirmedScreenNode ? (
              <button
                type="button"
                className="appdev-button"
                onClick={() => onOpenScreen(unconfirmedScreenNode)}
              >
                去 ① 定产品确认「{unconfirmedScreenNode.name}」
              </button>
            ) : null
          })()}
          {canMutate && (
            <>
              <button
                type="button"
                className="appdev-button"
                disabled={actionBusy}
                onClick={() => setAuthorNoteOpen((v) => !v)}
              >
                {primaryAiLabel}
              </button>
              {!data.allCasesConfirmed && (
                <button
                  type="button"
                  className="appdev-button is-primary"
                  disabled={actionBusy || !data.canConfirmAll}
                  title={
                    data.confirmAllReason ||
                    (data.developmentDone
                      ? '确认全部用例并进入 ④ 迭代与验收'
                      : '预确认全部用例（② 开发完成后自动通过）')
                  }
                  onClick={() => void handleConfirmAll()}
                >
                  {data.developmentDone ? '确认全部用例，进入第 4 站' : '预确认全部用例'}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="appdev-button"
            disabled={loading}
            onClick={() => void loadCases()}
          >
            刷新
          </button>
        </div>
      </section>

      {authorNoteOpen && canMutate && (
        <div className="appdev-redraw-box" role="region" aria-label="向 AI 派发写用例任务">
          <div className="appdev-redraw-head">
            <strong>{primaryAiLabel}</strong>
            <span>
              会将指令登记到 <code>runs/3-cases/authoring.json</code>，并填入右侧本地 Agent
              对话框等待你发送。
            </span>
          </div>
          <textarea
            className="appdev-redraw-input"
            rows={2}
            placeholder="补充说明（可选，例如：重点补齐离线/弱网与权限被拒场景，或指定机器/人工边界）…"
            value={authorNote}
            disabled={actionBusy}
            onChange={(e) => setAuthorNote(e.target.value)}
          />
          <div className="appdev-redraw-actions">
            <button
              type="button"
              className="appdev-button is-primary"
              disabled={actionBusy}
              onClick={async () => {
                const res = await runAction({
                  action: 'author',
                  featurePath: feature.path,
                  mode: primaryAiMode,
                  ...(authorNote.trim() ? { note: authorNote.trim() } : {}),
                })
                if (res?.ok) {
                  setAuthorNoteOpen(false)
                  setAuthorNote('')
                }
              }}
            >
              生成写用例指令
            </button>
            <button
              type="button"
              className="appdev-button"
              disabled={actionBusy}
              onClick={() => setAuthorNoteOpen(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      <dl className="appdev-counts">
        <div>
          <dt>已有用例</dt>
          <dd>{data.totalCases}</dd>
        </div>
        <div>
          <dt>已覆盖格</dt>
          <dd>
            {data.coveredCells}/{data.totalCells}
          </dd>
        </div>
        <div>
          <dt>不适用格</dt>
          <dd>{data.naCells}</dd>
        </div>
        <div>
          <dt>缺用例格</dt>
          <dd className={data.missingCells > 0 ? 'appdev-count-warn' : ''}>{data.missingCells}</dd>
        </div>
        <div>
          <dt>已确认画面</dt>
          <dd>
            {data.confirmedBlocks}/{data.totalBlocks}
          </dd>
        </div>
      </dl>

      {data.questions.length > 0 && (
        <section className="appdev-dev-box" aria-label="需你定的用例问题">
          <div className="appdev-dev-box-head">
            <div>
              <h2>需你定（{data.questions.length}）</h2>
              <p>以下问题阻塞对应画面块的用例确认，请先在 ① 定产品明确或让 AI 按结论更新。</p>
            </div>
          </div>
          <div className="appdev-cases-questions">
            {data.questions.map((q) => {
              const targetId = q.targetScreen ?? q.screen
              return (
                <div key={q.id} className="appdev-cases-question-card">
                  <strong>
                    {blockById.get(targetId)?.title ?? targetId} × {q.type}
                  </strong>
                  <p>{q.text}</p>
                  {q.options.length > 0 && (
                    <div className="appdev-cases-question-opts">备选：{q.options.join(' / ')}</div>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      <section className="appdev-dev-box" aria-label="六列覆盖矩阵">
        <div className="appdev-dev-box-head">
          <div>
            <h2>覆盖表 · 画面 × 六类情况</h2>
            <p>
              点击任意格子可查看/新增用例、标为不适用或让 AI 补写；确认记录写入{' '}
              <code>runs/4-iterate/screens.json</code>。
            </p>
          </div>
          <div className="appdev-actions">
            {canMutate && (
              <button
                type="button"
                className="appdev-button"
                disabled={actionBusy}
                onClick={() => openCreateForm()}
              >
                + 新增用例
              </button>
            )}
            {canMutate && !hasUnassignedBlock && (
              <button
                type="button"
                className="appdev-button"
                disabled={actionBusy}
                onClick={() => openCreateForm(PRODUCT_CASE_UNASSIGNED)}
              >
                + 跨画面用例
              </button>
            )}
          </div>
        </div>

        {data.blocks.length > 0 ? (
          <div className="appdev-cases-table-wrap">
            <table className="appdev-cases-table">
              <thead>
                <tr>
                  <th>画面</th>
                  {data.situations.map((situation) => (
                    <th key={situation}>{situation}</th>
                  ))}
                  <th>检查与确认</th>
                </tr>
              </thead>
              <tbody>
                {data.blocks.map((block) => {
                  const status = blockStatusLabel(block)
                  const screenNode = screenNodeById.get(block.screenId)
                  const rowSelected = selectedScreenId === block.screenId && !selectedSituation
                  return (
                    <tr
                      key={block.screenId}
                      className={selectedScreenId === block.screenId ? 'is-row-active' : ''}
                    >
                      <td className="appdev-cases-screen-col">
                        <div className="appdev-cases-screen-cell">
                          <button
                            type="button"
                            className={`appdev-cases-row-btn${rowSelected ? ' is-selected' : ''}`}
                            onClick={() => handleSelectRow(block.screenId)}
                          >
                            <strong>{block.title}</strong>
                            <span className="appdev-mono">{block.screenId}</span>
                          </button>
                          {screenNode && (
                            <button
                              type="button"
                              className="appdev-link"
                              onClick={() => onOpenScreen(screenNode)}
                            >
                              看样稿
                            </button>
                          )}
                        </div>
                      </td>
                      {block.cells.map((cell) => {
                        const isSelected =
                          selectedScreenId === block.screenId &&
                          selectedSituation === cell.situation
                        return (
                          <td key={cell.situation}>
                            <button
                              type="button"
                              className={`appdev-cases-cell is-${cell.state}${isSelected ? ' is-selected' : ''}`}
                              title={
                                cell.gap
                                  ? `不适用：${cell.gap}`
                                  : cell.count > 0
                                    ? `${block.title} × ${cell.situation}（${cell.count} 条用例）`
                                    : `${block.title} × ${cell.situation}（缺用例，点击补写或标为不适用）`
                              }
                              onClick={() => handleSelectCell(block.screenId, cell.situation)}
                            >
                              {cellLabel(cell)}
                            </button>
                          </td>
                        )
                      })}
                      <td className="appdev-cases-confirm-col">
                        <div className="appdev-cases-confirm-cell">
                          <span
                            className={`appdev-screen-badge is-${status.tone}`}
                            title={block.confirmReason || status.text}
                          >
                            {status.text}
                          </span>
                          {canMutate && block.changed && (
                            <button
                              type="button"
                              className="appdev-button appdev-btn-xs"
                              disabled={actionBusy}
                              title="已按最新定稿核对/修改完本画面用例后，标记为已同步"
                              onClick={() =>
                                void runAction({
                                  action: 'syncDesign',
                                  featurePath: feature.path,
                                  screenId: block.screenId,
                                  expectedDigest: block.digest,
                                })
                              }
                            >
                              标记已同步
                            </button>
                          )}
                          {canMutate &&
                            (block.confirmed ? (
                              <button
                                type="button"
                                className="appdev-button appdev-btn-xs"
                                disabled={actionBusy}
                                onClick={() => void handleWithdrawBlock(block)}
                              >
                                撤回
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="appdev-button appdev-btn-xs is-primary"
                                disabled={actionBusy || Boolean(block.confirmReason)}
                                title={block.confirmReason || `确认「${block.title}」用例覆盖`}
                                onClick={() => void handleConfirmBlock(block)}
                              >
                                确认本画面
                              </button>
                            ))}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="appdev-dev-empty">本功能尚未登记画面，请先在 ① 定产品准备画面资料。</p>
        )}
      </section>

      {selectedBlock && selectedCell && (
        <section className="appdev-dev-box" aria-label="当前覆盖格详情">
          <div className="appdev-dev-box-head">
            <div>
              <h2>
                {selectedBlock.title} × {selectedCell.situation}
              </h2>
              <p>
                {selectedCell.count > 0
                  ? `当前有 ${selectedCell.count} 条用例覆盖此格。`
                  : selectedCell.gap
                    ? `当前标为不适用：${selectedCell.gap}`
                    : '当前为缺格，需补充至少 1 条用例或填写不适用理由。'}
              </p>
            </div>
            <div className="appdev-actions">
              {canMutate && (
                <>
                  <button
                    type="button"
                    className="appdev-button is-primary"
                    disabled={actionBusy}
                    onClick={() => openCreateForm(selectedBlock.screenId, selectedCell.situation)}
                  >
                    + 在此格新增用例
                  </button>
                  {selectedCell.count === 0 && (
                    <button
                      type="button"
                      className="appdev-button"
                      disabled={actionBusy}
                      onClick={() => {
                        setGapReasonDraft(selectedCell.gap)
                        setGapEditorDigest(selectedBlock.digest)
                        setGapEditorOpen((v) => !v)
                      }}
                    >
                      {selectedCell.gap ? '修改不适用理由' : '标为不适用'}
                    </button>
                  )}
                  {selectedCell.count === 0 && selectedCell.gap && (
                    <button
                      type="button"
                      className="appdev-button"
                      disabled={actionBusy}
                      onClick={() => void handleClearGap()}
                    >
                      取消不适用
                    </button>
                  )}
                  <button
                    type="button"
                    className="appdev-button"
                    disabled={actionBusy}
                    onClick={() =>
                      void runAction({
                        action: 'author',
                        featurePath: feature.path,
                        mode: 'cell',
                        screenId: selectedBlock.screenId,
                        situation: selectedCell.situation,
                        expectedDigest: selectedBlock.digest,
                      })
                    }
                  >
                    {selectedCell.gap ? '我认为要测，让 AI 补写' : '让 AI 补写此格'}
                  </button>
                </>
              )}
            </div>
          </div>

          {(selectedCell.gapAuthorReason || selectedCell.gapReviewNote) && (
            <div className="appdev-cases-meta-grid">
              {selectedCell.gapAuthorReason && (
                <div>
                  <strong>不适用说明</strong>
                  <p>{selectedCell.gapAuthorReason}</p>
                </div>
              )}
              {selectedCell.gapReviewNote && (
                <div>
                  <strong>核验意见</strong>
                  <p>{selectedCell.gapReviewNote}</p>
                </div>
              )}
            </div>
          )}

          {gapEditorOpen && canMutate && selectedCell.count === 0 && (
            <div className="appdev-redraw-box">
              <div className="appdev-redraw-head">
                <strong>填写不适用理由</strong>
                <span>
                  写入 <code>cases/index.yaml</code> 的 <code>gaps</code>，填写后此格不再计为缺格。
                </span>
              </div>
              <textarea
                className="appdev-redraw-input"
                rows={2}
                placeholder="说明为何此画面不存在此类情况，或已由哪条跨画面用例覆盖…"
                value={gapReasonDraft}
                disabled={actionBusy}
                onChange={(e) => setGapReasonDraft(e.target.value)}
              />
              <div className="appdev-redraw-actions">
                <button
                  type="button"
                  className="appdev-button is-primary"
                  disabled={actionBusy || !gapReasonDraft.trim()}
                  onClick={() => void handleSaveGap()}
                >
                  保存不适用理由
                </button>
                <button
                  type="button"
                  className="appdev-button"
                  disabled={actionBusy}
                  onClick={() => setGapEditorOpen(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {caseForm && canMutate && (
        <section className="appdev-dev-box appdev-case-editor" aria-label="编辑或新建用例">
          <div className="appdev-dev-box-head">
            <div>
              <h2>{caseForm.mode === 'edit' ? `编辑用例 ${caseForm.caseId}` : '新建用例'}</h2>
              <p>
                写入 <code>cases/&lt;caseId&gt;/case.yaml</code>
                ，目录名与编号一致且永不复用已删编号。
              </p>
            </div>
          </div>
          <div className="appdev-case-form-grid">
            <label>
              <span>归属画面</span>
              <select
                value={caseForm.screenId}
                disabled={actionBusy || caseForm.mode === 'edit'}
                onChange={(e) => {
                  const nextScreenId = e.target.value
                  setCaseForm({
                    ...caseForm,
                    screenId: nextScreenId,
                    baseDigest: blockById.get(nextScreenId)?.digest ?? 'new-unassigned-block',
                  })
                }}
              >
                {data.blocks.map((b) => (
                  <option key={b.screenId} value={b.screenId}>
                    {b.title} ({b.screenId})
                  </option>
                ))}
                {!hasUnassignedBlock && (
                  <option value={PRODUCT_CASE_UNASSIGNED}>未归属画面（跨画面）</option>
                )}
              </select>
            </label>
            <label>
              <span>六类情况</span>
              <select
                value={caseForm.situation}
                disabled={actionBusy}
                onChange={(e) =>
                  setCaseForm({ ...caseForm, situation: e.target.value as ProductCaseSituation })
                }
              >
                {PRODUCT_CASE_SITUATIONS.map((sit) => (
                  <option key={sit} value={sit}>
                    {sit}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>轮次</span>
              <select
                value={String(caseForm.round)}
                disabled={actionBusy}
                onChange={(e) =>
                  setCaseForm({ ...caseForm, round: e.target.value === '2' ? 2 : 1 })
                }
              >
                <option value="1">第 1 轮（主路径/高风险）</option>
                <option value="2">第 2 轮（补充/边界）</option>
              </select>
            </label>
            <label>
              <span>验证方式</span>
              <select
                value={caseForm.verify}
                disabled={actionBusy}
                onChange={(e) =>
                  setCaseForm({ ...caseForm, verify: e.target.value as ProductCaseVerify })
                }
              >
                {PRODUCT_CASE_VERIFY_TYPES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="appdev-case-field">
            <span>用例名称</span>
            <input
              type="text"
              placeholder="简明描述要验证的行为，如：一个按钮覆盖四份协议"
              value={caseForm.name}
              disabled={actionBusy}
              onChange={(e) => setCaseForm({ ...caseForm, name: e.target.value })}
            />
          </label>
          <label className="appdev-case-field">
            <span>前提（given）</span>
            <textarea
              rows={2}
              placeholder="测试开始前的账号、权限、页面或设备状态…"
              value={caseForm.given}
              disabled={actionBusy}
              onChange={(e) => setCaseForm({ ...caseForm, given: e.target.value })}
            />
          </label>
          <label className="appdev-case-field">
            <span>操作（when）</span>
            <textarea
              rows={2}
              placeholder="用户或测试脚本执行的具体步骤…"
              value={caseForm.when}
              disabled={actionBusy}
              onChange={(e) => setCaseForm({ ...caseForm, when: e.target.value })}
            />
          </label>
          <label className="appdev-case-field">
            <span>应该看到（then）</span>
            <textarea
              rows={3}
              placeholder="清晰、可观察、可判定的预期结果…"
              value={caseForm.then}
              disabled={actionBusy}
              onChange={(e) => setCaseForm({ ...caseForm, then: e.target.value })}
            />
          </label>
          <label className="appdev-case-field">
            <span>需要的素材（可选，用顿号或逗号分隔）</span>
            <input
              type="text"
              placeholder="如：测试音频样本、离线 GPS 路线文件"
              value={caseForm.materialsText}
              disabled={actionBusy}
              onChange={(e) => setCaseForm({ ...caseForm, materialsText: e.target.value })}
            />
          </label>
          <div className="appdev-redraw-actions">
            <button
              type="button"
              className="appdev-button is-primary"
              disabled={
                actionBusy ||
                !caseForm.name.trim() ||
                !caseForm.given.trim() ||
                !caseForm.when.trim() ||
                !caseForm.then.trim()
              }
              onClick={() => void handleSaveCase()}
            >
              {caseForm.mode === 'edit' ? '保存修改' : '保存新用例'}
            </button>
            <button
              type="button"
              className="appdev-button"
              disabled={actionBusy}
              onClick={() => setCaseForm(null)}
            >
              取消
            </button>
          </div>
        </section>
      )}

      <section className="appdev-dev-box" aria-label="用例清单与详情">
        <div className="appdev-dev-box-head">
          <div>
            <h2>
              用例清单（{filteredCases.length}
              {selectedScreenId ||
              selectedSituation ||
              roundFilter !== 'all' ||
              verifyFilter !== 'all'
                ? ` / 共 ${data.totalCases}`
                : ''}
              ）
            </h2>
            <p>
              {selectedScreenId
                ? `当前筛选：${blockById.get(selectedScreenId)?.title ?? selectedScreenId}${selectedSituation ? ` × ${selectedSituation}` : ''}`
                : '展示本功能全部用例；点击上方覆盖表中的画面或格子可按格筛选。'}
            </p>
          </div>
          <div className="appdev-cases-filters">
            <select
              aria-label="按轮次筛选"
              value={roundFilter}
              onChange={(e) => setRoundFilter(e.target.value as 'all' | '1' | '2')}
            >
              <option value="all">全部轮次</option>
              <option value="1">第 1 轮</option>
              <option value="2">第 2 轮</option>
            </select>
            <select
              aria-label="按验证方式筛选"
              value={verifyFilter}
              onChange={(e) => setVerifyFilter(e.target.value as 'all' | ProductCaseVerify)}
            >
              <option value="all">全部验证方式</option>
              {PRODUCT_CASE_VERIFY_TYPES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            {(selectedScreenId ||
              selectedSituation ||
              roundFilter !== 'all' ||
              verifyFilter !== 'all') && (
              <button type="button" className="appdev-button" onClick={handleClearFilter}>
                清除筛选
              </button>
            )}
          </div>
        </div>

        {filteredCases.length > 0 ? (
          <div className="appdev-cases-split">
            <div className="appdev-cases-list" role="listbox" aria-label="用例列表">
              {filteredCases.map((item) => {
                const isSelected = activeCase?.id === item.id
                return (
                  <button
                    type="button"
                    key={item.id}
                    role="option"
                    {...productMenuEvents(feature, {
                      item: { type: 'case', caseId: item.id },
                      title: item.name,
                    })}
                    aria-selected={isSelected}
                    className={`appdev-case-row${isSelected ? ' is-selected' : ''}`}
                    onClick={() => {
                      setSelectedCaseId(item.id)
                      setDeleteTargetId(null)
                      setOpinionCaseId(null)
                    }}
                  >
                    <div className="appdev-case-row-top">
                      <code className="appdev-mono">{item.id}</code>
                      <span className="appdev-case-row-name">
                        {item.name}
                        {item.seen ? ' ✓' : ''}
                      </span>
                    </div>
                    <div className="appdev-case-row-meta">
                      <span>{blockById.get(item.screen)?.title ?? item.screen}</span>
                      <span>{item.type}</span>
                      <span>第 {item.round} 轮</span>
                      <span className="appdev-screen-badge">{item.verify}</span>
                      <span
                        className={`appdev-screen-badge${item.status === '通过' ? ' is-done' : item.status === '待修改' || item.status === '必须改' || item.status === '需你定' ? ' is-warn' : ''}`}
                      >
                        {item.status}
                      </span>
                    </div>
                  </button>
                )
              })}
            </div>

            {activeCase && (
              <article className="appdev-case-detail" aria-label={`用例 ${activeCase.id} 详情`}>
                <header className="appdev-case-detail-head">
                  <div>
                    <code className="appdev-mono">{activeCase.id}</code>
                    <h3>{activeCase.name}</h3>
                  </div>
                  <div className="appdev-tag-row">
                    <span className="appdev-tag">
                      {blockById.get(activeCase.screen)?.title ?? activeCase.screen}
                    </span>
                    <span className="appdev-tag">{activeCase.type}</span>
                    <span className="appdev-tag">第 {activeCase.round} 轮</span>
                    <span className="appdev-tag">{activeCase.verify}</span>
                  </div>
                </header>

                <dl className="appdev-case-kv">
                  <div>
                    <dt>前提（given）</dt>
                    <dd>{activeCase.given}</dd>
                  </div>
                  <div>
                    <dt>操作（when）</dt>
                    <dd>{activeCase.when}</dd>
                  </div>
                  <div>
                    <dt>应该看到（then）</dt>
                    <dd>{activeCase.then}</dd>
                  </div>
                  {activeCase.materials && activeCase.materials.length > 0 && (
                    <div>
                      <dt>需要的素材</dt>
                      <dd>{activeCase.materials.join('、')}</dd>
                    </div>
                  )}
                  {activeCase.sourceQuote && (
                    <div>
                      <dt>对应说明原句</dt>
                      <dd className="appdev-case-quote">{activeCase.sourceQuote}</dd>
                    </div>
                  )}
                  {activeCase.authorReason && (
                    <div>
                      <dt>写作依据</dt>
                      <dd>{activeCase.authorReason}</dd>
                    </div>
                  )}
                  {activeCase.reviewNote && (
                    <div>
                      <dt>核验意见</dt>
                      <dd>{activeCase.reviewNote}</dd>
                    </div>
                  )}
                </dl>

                {activeCase.blockingNote && (
                  <div className="appdev-banner is-error">必须修改：{activeCase.blockingNote}</div>
                )}

                {activeCase.opinion && (
                  <div className="appdev-banner is-error">待修改意见：{activeCase.opinion}</div>
                )}

                {canMutate && (
                  <div className="appdev-case-detail-actions">
                    <button
                      type="button"
                      className="appdev-button"
                      disabled={actionBusy}
                      onClick={() => {
                        const block = blockById.get(activeCase.screen)
                        if (!block) return
                        void runAction({
                          action: 'toggleSeen',
                          featurePath: feature.path,
                          caseId: activeCase.id,
                          screenId: activeCase.screen,
                          expectedDigest: block.digest,
                        })
                      }}
                    >
                      {activeCase.seen ? '✓ 已看过' : '标记已看过'}
                    </button>
                    <button
                      type="button"
                      className="appdev-button"
                      disabled={actionBusy}
                      onClick={() => openEditForm(activeCase)}
                    >
                      编辑用例
                    </button>
                    <button
                      type="button"
                      className="appdev-button"
                      disabled={actionBusy}
                      onClick={() => {
                        setDeleteTargetId(null)
                        setOpinionCaseId((cur) => (cur === activeCase.id ? null : activeCase.id))
                        setOpinionNote(activeCase.opinion ?? '')
                      }}
                    >
                      写意见让 AI 改
                    </button>
                    <button
                      type="button"
                      className="appdev-button"
                      disabled={actionBusy}
                      onClick={() => {
                        setOpinionCaseId(null)
                        setDeleteTargetDigest(blockById.get(activeCase.screen)?.digest ?? '')
                        setDeleteTargetId((cur) => (cur === activeCase.id ? null : activeCase.id))
                        setDeleteEmptyMode('later')
                        setDeleteGapReason('')
                      }}
                    >
                      删掉归档
                    </button>
                  </div>
                )}

                {opinionCaseId === activeCase.id && canMutate && (
                  <div className="appdev-redraw-box">
                    <div className="appdev-redraw-head">
                      <strong>写修改意见（{activeCase.id}）</strong>
                      <span>
                        登记到 <code>runs/3-cases/authoring.json</code> 并在右侧对话生成修改指令。
                      </span>
                    </div>
                    <textarea
                      className="appdev-redraw-input"
                      rows={2}
                      placeholder="说明这条用例的前提、步骤或预期需要怎么调整…"
                      value={opinionNote}
                      disabled={actionBusy}
                      onChange={(e) => setOpinionNote(e.target.value)}
                    />
                    <div className="appdev-redraw-actions">
                      <button
                        type="button"
                        className="appdev-button is-primary"
                        disabled={actionBusy || !opinionNote.trim()}
                        onClick={() => void handleSubmitOpinion(activeCase)}
                      >
                        提交意见并生成指令
                      </button>
                      <button
                        type="button"
                        className="appdev-button"
                        disabled={actionBusy}
                        onClick={() => setOpinionCaseId(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {deleteTargetId === activeCase.id &&
                  canMutate &&
                  (() => {
                    const block = blockById.get(activeCase.screen)
                    const cell = block?.cells.find((c) => c.situation === activeCase.type)
                    const isLastInCell = (cell?.count ?? 0) === 1
                    return (
                      <div className="appdev-redraw-box">
                        <div className="appdev-redraw-head">
                          <strong>删掉并归档 {activeCase.id}</strong>
                          <span>
                            整个目录会移至 <code>runs/3-cases/removed/{activeCase.id}</code>
                            ，编号永不复用。
                          </span>
                        </div>
                        {isLastInCell && (
                          <div className="appdev-cases-delete-opts">
                            <p>这是该格最后一条用例，删完后该格将变空，请选择处理方式：</p>
                            <label>
                              <input
                                type="radio"
                                name={`delete-empty-${activeCase.id}`}
                                checked={deleteEmptyMode === 'later'}
                                onChange={() => setDeleteEmptyMode('later')}
                              />
                              先空着（记为缺格，稍后补写）
                            </label>
                            <label>
                              <input
                                type="radio"
                                name={`delete-empty-${activeCase.id}`}
                                checked={deleteEmptyMode === 'gap'}
                                onChange={() => setDeleteEmptyMode('gap')}
                              />
                              同时将此格标为不适用（需填写理由）
                            </label>
                            {deleteEmptyMode === 'gap' && (
                              <textarea
                                className="appdev-redraw-input"
                                rows={2}
                                placeholder="填写此格不适用理由…"
                                value={deleteGapReason}
                                disabled={actionBusy}
                                onChange={(e) => setDeleteGapReason(e.target.value)}
                              />
                            )}
                          </div>
                        )}
                        <div className="appdev-redraw-actions">
                          <button
                            type="button"
                            className="appdev-button is-primary"
                            disabled={
                              actionBusy ||
                              (isLastInCell && deleteEmptyMode === 'gap' && !deleteGapReason.trim())
                            }
                            onClick={() => void handleDeleteConfirm(activeCase)}
                          >
                            确认删掉归档
                          </button>
                          <button
                            type="button"
                            className="appdev-button"
                            disabled={actionBusy}
                            onClick={() => setDeleteTargetId(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )
                  })()}
              </article>
            )}
          </div>
        ) : (
          <p className="appdev-dev-empty">
            当前筛选条件下暂无用例。可点击上方「+ 新增用例」手动编写，或点击「让 AI 写用例」。
          </p>
        )}
      </section>

      {data.history.length > 0 && (
        <details className="appdev-cases-history">
          <summary>
            检查与重写记录（最近 {data.history.length} 条 · 共 {data.authoringRuns} 批）
          </summary>
          <div className="appdev-cases-history-list">
            {data.history.map((item, idx) => (
              <div key={idx} className="appdev-cases-history-item">
                <div>
                  <strong>
                    {item.run !== undefined ? `第 ${item.run} 批` : '记录'}
                    {item.round ? ` · 第 ${item.round} 次重写` : ''}
                  </strong>{' '}
                  <span>{item.summary}</span>
                </div>
                {item.detail && <p>{item.detail}</p>}
              </div>
            ))}
          </div>
        </details>
      )}

      <p className="appdev-cases-footnote">
        回归用例单列在 ④ 迭代与验收的回归问题清单；删掉的用例完整归档于{' '}
        <code>runs/3-cases/removed/</code>，编号不复用。
      </p>
    </div>
  )
}
