import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import {
  PLATFORM_SPECS,
  autoFillPlatform,
  buildCardSvg,
  buildFinalMarkdown,
  finalFileName,
  generateCandidates,
  markdownRelativePath,
  nextVersion,
  parseTags,
  slugify,
  splitPoints,
  uniqueName,
  validatePlatform,
  type CreationCandidate,
  type CreationPlatformId,
  type PlatformFields,
} from './company-creation-core'
import { svgToPngBase64 } from './company-creation-card'
import {
  buildAdaptRequest,
  buildCandidatesRequest,
  dismissCreationJob,
  isActiveJob,
  pendingFactCount,
  resumeCreationJob,
  startCreationJob,
  stopCreationJob,
  useCreationJob,
  type CreationJob,
  type CreationJobKind,
} from './company-creation-agent'
import { emptyDraft, loadCreationDraft, saveCreationDraft } from './company-creation-draft'
import './company-creation.css'

interface Props {
  workspaceRef: LocalWorkspaceRef
  onSelect: (markdownPath: string) => void
}

interface Entry {
  name: string
  path: string
}

const IMAGE_RE = /\.(png|jpe?g|webp)$/iu

const JOB_LABEL: Record<CreationJobKind, string> = {
  candidates: '生成候选',
  adapt: '适配平台',
}

function openJobConversation(conversationId: string): void {
  useAgentStore.getState().switchConversation(conversationId)
  useUIStore.getState().setAgentPanelMode('right', 'user')
}

function Elapsed({ since }: { since: number }): ReactElement {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <>{Math.max(0, Math.round((now - since) / 1000))} 秒</>
}

/** Agent 任务的状态、停止、打开会话和失败原因。结果本身由各区域自己展示。 */
function JobStatus({
  job,
  kind,
  root,
  hint,
}: {
  job: CreationJob | undefined
  kind: CreationJobKind
  root: string
  hint?: string
}): ReactElement | null {
  if (!job || job.kind !== kind) return null
  const name = JOB_LABEL[kind]
  const active = isActiveJob(job)
  return (
    <div className="cc-job" role="status" data-status={job.status}>
      {active && (
        <span>
          {job.stopRequested ? `正在停止${name}…` : `Agent 正在${name}…`}已用{' '}
          <Elapsed since={job.startedAt} />
        </span>
      )}
      {job.status === 'failed' && (
        <span className="cc-issue">
          Agent {name}没有完成：{job.issue}
          输入和工作稿都还在。{hint}
        </span>
      )}
      {job.status === 'stopped' && <span>已停止{name}，输入和工作稿都还在。</span>}
      {job.status === 'done' && <span>Agent 已完成{name}，结果只是建议，不会自动覆盖工作稿。</span>}
      {job.notice && <span className="cc-notice">{job.notice}</span>}
      {job.stopError && <span className="cc-issue">停止失败：{job.stopError}</span>}
      <span className="cc-job-actions">
        {active && !job.stopRequested && (
          <button onClick={() => void stopCreationJob(root)}>停止</button>
        )}
        <button onClick={() => openJobConversation(job.conversationId)}>打开会话</button>
        {!active && <button onClick={() => dismissCreationJob(root)}>知道了</button>}
      </span>
    </div>
  )
}

async function listDir(dir: string): Promise<Entry[]> {
  try {
    const entries = await window.cclinkStudio.fs.readDir(dir)
    return entries.filter((e) => e.type === 'file').map((e) => ({ name: e.name, path: e.path }))
  } catch {
    return []
  }
}

async function listAssetImages(materialDir: string): Promise<Entry[]> {
  try {
    const entries = await window.cclinkStudio.fs.readDir(materialDir)
    const nested = await Promise.all(
      entries
        .filter((e) => e.type === 'directory' && e.name.endsWith('.assets'))
        .map((e) => listDir(e.path)),
    )
    return nested.flat().filter((e) => IMAGE_RE.test(e.name))
  } catch {
    return []
  }
}

/** 切换工作区时整体重挂载，各工作区恢复自己的编辑现场。 */
export function CompanyCreation({ workspaceRef, onSelect }: Props): ReactElement {
  return (
    <CompanyCreationInner key={workspaceRef.path} workspaceRef={workspaceRef} onSelect={onSelect} />
  )
}

function CompanyCreationInner({ workspaceRef, onSelect }: Props): ReactElement {
  const root = workspaceRef.path
  const rootRef = useRef(root)
  rootRef.current = root
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const stale = (r: string): boolean => !mounted.current || rootRef.current !== r
  const [drafts, setDrafts] = useState<Entry[]>([])

  const [sources, setSources] = useState<Entry[]>([])
  const [materials, setMaterials] = useState<Entry[]>([])
  const [finals, setFinals] = useState<Entry[]>([])
  const [initial] = useState(() => loadCreationDraft(root))
  const [title, setTitle] = useState(initial.title)
  const [pointsText, setPointsText] = useState(initial.pointsText)
  const [source, setSource] = useState('')
  const [sourcePath, setSourcePath] = useState(initial.sourcePath)
  const sourceToken = useRef(0)
  const [picked, setPicked] = useState<string[]>(initial.picked)
  const [body, setBody] = useState(initial.body)
  const [checked, setChecked] = useState<CreationPlatformId[]>(initial.checked)
  const [fields, setFields] = useState<Record<string, PlatformFields>>(initial.fields)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [candidates, setCandidates] = useState<CreationCandidate[]>(initial.candidates)
  const [candidatesOrigin, setCandidatesOrigin] = useState(initial.candidatesOrigin)
  const [suggestions, setSuggestions] = useState(initial.suggestions)
  const [takenJobId, setTakenJobId] = useState(initial.takenJobId)
  const [unsaved, setUnsaved] = useState(false)
  const [tagText, setTagText] = useState<Record<string, string>>({})
  const job = useCreationJob(root)
  const jobActive = isActiveJob(job)
  useEffect(() => {
    resumeCreationJob(root)
  }, [root])

  // 结果一到就收进编辑现场，之后关掉提示、重新生成或改做适配都不会带走它。
  useEffect(() => {
    if (job?.status !== 'done' || job.id === takenJobId) return
    setTakenJobId(job.id)
    if (job.candidates) {
      setCandidates(job.candidates)
      setCandidatesOrigin('agent')
    }
    if (job.suggestions) setSuggestions(job.suggestions)
  }, [job, takenJobId])

  // 每次改动立即写到本机；写不进去时明确提示，不假装已保存。
  useEffect(() => {
    setUnsaved(
      !saveCreationDraft(root, {
        title,
        pointsText,
        sourcePath,
        picked,
        body,
        checked,
        fields,
        candidates,
        candidatesOrigin,
        suggestions,
        takenJobId,
      }),
    )
  }, [
    root,
    title,
    pointsText,
    sourcePath,
    picked,
    body,
    checked,
    fields,
    candidates,
    candidatesOrigin,
    suggestions,
    takenJobId,
  ])

  const refresh = useCallback(async () => {
    const r = root
    const [src, mat, fin, top, assets] = await Promise.all([
      listDir(`${r}/运营/原稿`),
      listDir(`${r}/运营/素材`),
      listDir(`${r}/运营/定稿`),
      listDir(r),
      listAssetImages(`${r}/运营/素材`),
    ])
    if (!mounted.current || rootRef.current !== r) return
    setDrafts(src.filter((e) => /\.md$/iu.test(e.name)))
    setSources([...src, ...top.filter((e) => /\.md$/iu.test(e.name))])
    setMaterials([
      ...mat.filter((e) => IMAGE_RE.test(e.name)),
      ...assets,
      ...top.filter((e) => IMAGE_RE.test(e.name)),
    ])
    setFinals(
      fin.filter((e) => /\.md$/iu.test(e.name)).sort((a, b) => b.name.localeCompare(a.name)),
    )
  }, [root])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const confirmReplaceBody = (next: string, action: string): boolean =>
    !body.trim() ||
    body.trim() === next.trim() ||
    window.confirm(`工作稿里已有内容，${action}会替换它。确定替换吗？（可以先点“存草稿”留一份）`)

  const loadDraft = async (path: string): Promise<void> => {
    const r = root
    try {
      const doc = await window.cclinkStudio.fs.readTextDocument(path)
      if (!stale(r)) {
        if (!confirmReplaceBody(doc.content, '载入草稿')) return
        setPicked([])
        setBody(doc.content)
        setMessage('已载入草稿到工作稿')
      }
    } catch (e) {
      if (!stale(r)) setMessage(`载入草稿失败：${(e as Error).message}`)
    }
  }

  /** 仅 status === 'saved' 才算成功；冲突（目标已存在）按错误处理。 */
  const createOnly = async (filePath: string, content: string): Promise<void> => {
    const result = await window.cclinkStudio.fs.saveTextDocument({
      filePath,
      content,
      expectedHash: null,
    })
    if (result.status !== 'saved') throw new Error('目标文件已存在或已变化，未覆盖，请重试')
  }

  const loadSource = async (path: string): Promise<void> => {
    const r = root
    setSourcePath(path)
    const token = ++sourceToken.current
    setSource('')
    if (!path) return
    try {
      const doc = await window.cclinkStudio.fs.readTextDocument(path)
      if (!stale(r) && token === sourceToken.current) setSource(doc.content)
    } catch (e) {
      if (!stale(r) && token === sourceToken.current)
        setMessage(`读取原稿失败：${(e as Error).message}`)
    }
  }

  // 只存了原稿路径，恢复现场时重新读取内容。
  useEffect(() => {
    if (initial.sourcePath) void loadSource(initial.sourcePath)
  }, [])

  const startOver = (): void => {
    if (!window.confirm('清空标题、要点、候选、工作稿和平台内容？已存的草稿和定稿文件不受影响。'))
      return
    const next = emptyDraft()
    sourceToken.current++
    setTitle(next.title)
    setPointsText(next.pointsText)
    setSource('')
    setSourcePath(next.sourcePath)
    setPicked(next.picked)
    setBody(next.body)
    setChecked(next.checked)
    setFields(next.fields)
    setTagText({})
    setCandidates(next.candidates)
    setSuggestions(next.suggestions)
    dismissCreationJob(root)
    setMessage('已清空，可以写新稿')
  }

  const makeCard = async (): Promise<void> => {
    const r = root
    const points = splitPoints(pointsText)
    if (!title.trim() && !points.length) return setMessage('请先填写标题或要点再生成图卡')
    setBusy(true)
    try {
      const dir = `${r}/运营/素材`
      await window.cclinkStudio.fs.mkdir(dir)
      const holder = `${dir}/图卡.md`
      let holderExists = true
      try {
        await window.cclinkStudio.fs.stat(holder)
      } catch {
        holderExists = false
      }
      if (!holderExists) await createOnly(holder, '# 图卡素材\n')
      const png = await svgToPngBase64(buildCardSvg(title, points))
      if (stale(r)) return
      const existing = (await listAssetImages(dir)).map((e) => e.name)
      const name = uniqueName(`图卡-${slugify(title)}`, 'png', existing)
      const asset = await window.cclinkStudio.fs.saveDocumentAsset({
        documentPath: holder,
        fileName: name,
        mimeType: 'image/png',
        content: png,
        encoding: 'base64',
      })
      if (stale(r)) return
      setPicked((p) => [...p, asset.path])
      setMessage(`已生成素材 ${asset.fileName}`)
      await refresh()
    } catch (e) {
      if (!stale(r)) setMessage(`生成图卡失败：${(e as Error).message}`)
    } finally {
      if (!stale(r)) setBusy(false)
    }
  }

  /** 本地模板只按输入排版，不经过 Agent。 */
  const generate = (): void => {
    const list = generateCandidates({ title, points: splitPoints(pointsText), source })
    if (list.length) {
      setCandidates(list)
      setCandidatesOrigin('template')
    }
    setMessage(list.length ? '' : '请先填写标题、要点或选择原稿')
  }

  const generateWithAgent = async (): Promise<void> => {
    const r = root
    const points = splitPoints(pointsText)
    if (!title.trim() && !points.length && !source.trim())
      return setMessage('请先填写标题、要点或选择原稿')
    const imageNames = picked.map((p) => p.split('/').pop() ?? '')
    const error = await startCreationJob({
      root: r,
      kind: 'candidates',
      label: title.trim().slice(0, 30) || '候选稿',
      build: (ticket) => buildCandidatesRequest({ title, points, source, imageNames }, ticket),
    })
    if (error && !stale(r)) setMessage(error)
  }

  const adaptWithAgent = async (): Promise<void> => {
    const r = root
    if (!specs.length) return setMessage('请先勾选要适配的平台')
    if (!body.trim()) return setMessage('工作稿为空，请先采纳候选或写好工作稿')
    const error = await startCreationJob({
      root: r,
      kind: 'adapt',
      label: `适配 ${title.trim().slice(0, 30) || '工作稿'}`,
      platformIds: specs.map((s) => s.id),
      build: (ticket) => buildAdaptRequest({ title, body, platforms: specs }, ticket),
    })
    if (error && !stale(r)) setMessage(error)
  }

  const adopt = (candidate: CreationCandidate): void => {
    if (!confirmReplaceBody(candidate.body, '采纳')) return
    setBody(candidate.body)
    if (!title.trim()) setTitle(candidate.title)
    const pending = pendingFactCount(candidate.body)
    setMessage(
      pending
        ? `已采纳到工作稿。稿中有 ${pending} 处“（待补充：…）”，定稿前请补上。`
        : '已采纳到工作稿',
    )
  }

  const setPlatformFields = (id: string, next: PlatformFields): void => {
    setFields((f) => ({ ...f, [id]: next }))
    setTagText(({ [id]: _drop, ...rest }) => rest)
  }

  const dropSuggestion = (id: CreationPlatformId): void =>
    setSuggestions(({ [id]: _drop, ...rest }) => rest)

  const applySuggestion = (id: CreationPlatformId, next: PlatformFields): boolean => {
    const current = fields[id]
    const hasOwn = !!current && (current.title || current.summary || current.tags.length > 0)
    const same =
      !!current &&
      current.title === next.title &&
      current.summary === next.summary &&
      current.tags.join('\n') === next.tags.join('\n')
    if (
      hasOwn &&
      !same &&
      !window.confirm(
        `${PLATFORM_SPECS.find((s) => s.id === id)?.label} 平台已填了内容，采用建议会替换它。确定替换吗？`,
      )
    )
      return false
    setPlatformFields(id, next)
    dropSuggestion(id)
    return true
  }

  const imagesMarkdown = (): string =>
    picked.length
      ? '\n\n' +
        picked
          .map(
            (p) =>
              `![${(p.split('/').pop() ?? '').replace(/[[\]]/gu, '')}](${markdownRelativePath(`${root}/运营/定稿`, p)})`,
          )
          .join('\n\n')
      : ''

  const origin = candidatesOrigin === 'agent' ? 'Agent 生成' : '本地模板'
  const specs = PLATFORM_SPECS.filter((s) => checked.includes(s.id))
  const fieldsOf = (id: string): PlatformFields =>
    fields[id] ?? { title: title.trim(), summary: '', tags: [] }
  const issues = specs.flatMap((s) => validatePlatform(s, fieldsOf(s.id), body))

  const saveDraft = async (): Promise<void> => {
    const r = root
    if (!body.trim()) return setMessage('工作稿为空')
    setBusy(true)
    try {
      const dir = `${r}/运营/原稿`
      await window.cclinkStudio.fs.mkdir(dir)
      const existing = (await listDir(dir)).map((e) => e.name)
      const name = uniqueName(`草稿-${slugify(title)}`, 'md', existing)
      await createOnly(`${dir}/${name}`, body + imagesMarkdown())
      if (!stale(r)) {
        setMessage(`草稿已保存 ${name}`)
        await refresh()
      }
    } catch (e) {
      if (!stale(r)) setMessage(`保存草稿失败：${(e as Error).message}`)
    } finally {
      if (!stale(r)) setBusy(false)
    }
  }

  const finalize = async (): Promise<void> => {
    const r = root
    if (!body.trim()) return setMessage('工作稿为空')
    if (issues.length) return setMessage('平台字段未通过检查，请先补齐')
    setBusy(true)
    try {
      const dir = `${r}/运营/定稿`
      await window.cclinkStudio.fs.mkdir(dir)
      const slug = slugify(title)
      const version = nextVersion(
        slug,
        (await listDir(dir)).map((e) => e.name),
      )
      const target = `${dir}/${finalFileName(slug, version)}`
      const content = buildFinalMarkdown({
        title: title.trim() || slug,
        body: body + imagesMarkdown(),
        version,
        platforms: specs.map((spec) => ({ spec, fields: fieldsOf(spec.id) })),
      })
      // expectedHash null → 独占创建，已存在则冲突，旧版永不覆盖。
      await createOnly(target, content)
      if (stale(r)) return
      setMessage(`已定稿 v${version}`)
      await refresh()
      if (!stale(r)) onSelect(target)
    } catch (e) {
      if (!stale(r)) setMessage(`定稿失败：${(e as Error).message}`)
    } finally {
      if (!stale(r)) setBusy(false)
    }
  }

  const toggle = <T,>(list: T[], v: T): T[] =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v]

  return (
    <div className="company-creation">
      <section className="cc-col">
        <h3>1 素材与原稿</h3>
        <select value={sourcePath} onChange={(e) => void loadSource(e.target.value)}>
          <option value="">不使用原稿</option>
          {sources.map((s) => (
            <option key={s.path} value={s.path}>
              {s.name}
            </option>
          ))}
        </select>
        <input placeholder="标题" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea
          placeholder="要点（每行一条）"
          value={pointsText}
          onChange={(e) => setPointsText(e.target.value)}
        />
        <div className="cc-list">
          {materials.length === 0 && <span className="cc-muted">工作区暂无素材</span>}
          {materials.map((m) => (
            <label key={m.path}>
              <input
                type="checkbox"
                checked={picked.includes(m.path)}
                onChange={() => setPicked((p) => toggle(p, m.path))}
              />
              {m.name}
            </label>
          ))}
          {picked
            .filter((p) => !materials.some((m) => m.path === p))
            .map((p) => (
              <label key={p}>
                <input type="checkbox" checked onChange={() => setPicked((l) => toggle(l, p))} />
                {p.split('/').pop()}（没找到文件）
              </label>
            ))}
        </div>
        <button disabled={busy} onClick={() => void makeCard()}>
          生成素材图卡
        </button>
        <button disabled={busy || jobActive} onClick={startOver}>
          清空，写新稿
        </button>
      </section>
      <section className="cc-col">
        <h3>2 候选与工作稿</h3>
        <button disabled={busy || jobActive} onClick={() => void generateWithAgent()}>
          基于输入生成候选
        </button>
        <button disabled={busy || jobActive} onClick={generate}>
          用本地模板生成（不经过 Agent）
        </button>
        <JobStatus
          job={job}
          kind="candidates"
          root={root}
          hint="Agent 用不了时，仍可用“本地模板”。"
        />
        {candidates.map((c) => (
          <div key={c.id} className="cc-candidate">
            <b>{c.label}</b> <span className="cc-badge">{origin}</span>
            <pre>{c.body.slice(0, 300)}</pre>
            <button onClick={() => adopt(c)}>采纳到工作稿</button>
          </div>
        ))}
        <textarea
          className="cc-body"
          placeholder="工作稿 Markdown"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <button disabled={busy} onClick={() => void saveDraft()}>
          存草稿
        </button>
        {drafts.length > 0 && (
          <select value="" onChange={(e) => e.target.value && void loadDraft(e.target.value)}>
            <option value="">载入已有草稿…</option>
            {drafts.map((d) => (
              <option key={d.path} value={d.path}>
                {d.name}
              </option>
            ))}
          </select>
        )}
      </section>
      <section className="cc-col">
        <h3>3 平台适配与定稿</h3>
        {PLATFORM_SPECS.map((s) => (
          <div key={s.id} className="cc-platform">
            <label>
              <input
                type="checkbox"
                checked={checked.includes(s.id)}
                onChange={() => setChecked((c) => toggle(c, s.id))}
              />
              {s.label}
            </label>
            {checked.includes(s.id) && (
              <>
                <input
                  placeholder={`标题（≤${s.titleMax}字）`}
                  value={fieldsOf(s.id).title}
                  onChange={(e) =>
                    setFields((f) => ({
                      ...f,
                      [s.id]: { ...fieldsOf(s.id), title: e.target.value },
                    }))
                  }
                />
                {s.needsSummary && (
                  <input
                    placeholder="摘要"
                    value={fieldsOf(s.id).summary}
                    onChange={(e) =>
                      setFields((f) => ({
                        ...f,
                        [s.id]: { ...fieldsOf(s.id), summary: e.target.value },
                      }))
                    }
                  />
                )}
                <input
                  placeholder="标签（逗号分隔）"
                  value={tagText[s.id] ?? fieldsOf(s.id).tags.join(',')}
                  onChange={(e) => {
                    const text = e.target.value
                    setTagText((t) => ({ ...t, [s.id]: text }))
                    setFields((f) => ({
                      ...f,
                      [s.id]: { ...fieldsOf(s.id), tags: parseTags(text) },
                    }))
                  }}
                  onBlur={() => setTagText(({ [s.id]: _drop, ...rest }) => rest)}
                />
                <button
                  onClick={() => setPlatformFields(s.id, autoFillPlatform(s, fieldsOf(s.id), body))}
                >
                  一键补齐
                </button>
                {validatePlatform(s, fieldsOf(s.id), body).map((i) => (
                  <div key={i.message} className="cc-issue">
                    {i.message}
                  </div>
                ))}
              </>
            )}
          </div>
        ))}
        <button disabled={busy || jobActive || !specs.length} onClick={() => void adaptWithAgent()}>
          让 Agent 适配
        </button>
        <JobStatus job={job} kind="adapt" root={root} />
        {specs
          .filter((s) => suggestions[s.id])
          .map((s) => {
            const suggestion = suggestions[s.id]!
            return (
              <div key={s.id} className="cc-candidate cc-suggest">
                <b>{s.label}</b> <span className="cc-badge">Agent 建议</span>
                <div>标题：{suggestion.title}</div>
                {s.needsSummary && <div>摘要：{suggestion.summary || '（无）'}</div>}
                <div>标签：{suggestion.tags.join('，') || '（无）'}</div>
                {validatePlatform(s, suggestion, body).map((i) => (
                  <div key={i.message} className="cc-issue">
                    {i.message}
                  </div>
                ))}
                <button onClick={() => applySuggestion(s.id, suggestion)}>采用建议</button>
                <button onClick={() => dropSuggestion(s.id)}>不用</button>
              </div>
            )
          })}
        <button
          className="company-primary"
          disabled={busy || !body.trim()}
          onClick={() => void finalize()}
        >
          定稿新版本并带回宣发
        </button>
        <h4>历史定稿</h4>
        {finals.length === 0 && <span className="cc-muted">暂无定稿</span>}
        {finals.map((f) => (
          <div key={f.path} className="cc-final">
            <span>{f.name}</span>
            <button onClick={() => onSelect(f.path)}>选用</button>
          </div>
        ))}
      </section>
      {unsaved && (
        <div className="cc-message" role="alert">
          自动保存失败，离开后内容可能丢失，请先点“存草稿”。
        </div>
      )}
      {message && (
        <div className="cc-message" role="status">
          {message}
        </div>
      )}
    </div>
  )
}
