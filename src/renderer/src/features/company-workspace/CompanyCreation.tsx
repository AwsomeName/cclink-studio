import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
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

/** 切换工作区时整体重挂载，标题、要点、平台等状态全部重置。 */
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
  const [title, setTitle] = useState('')
  const [pointsText, setPointsText] = useState('')
  const [source, setSource] = useState('')
  const [sourcePath, setSourcePath] = useState('')
  const sourceToken = useRef(0)
  const [picked, setPicked] = useState<string[]>([])
  const [candidates, setCandidates] = useState<CreationCandidate[]>([])
  const [body, setBody] = useState('')
  const [checked, setChecked] = useState<CreationPlatformId[]>([])
  const [fields, setFields] = useState<Record<string, PlatformFields>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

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

  const loadDraft = async (path: string): Promise<void> => {
    const r = root
    try {
      const doc = await window.cclinkStudio.fs.readTextDocument(path)
      if (!stale(r)) {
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

  const generate = (): void => {
    const list = generateCandidates({ title, points: splitPoints(pointsText), source })
    setCandidates(list)
    setMessage(list.length ? '' : '请先填写标题、要点或选择原稿')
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
        </div>
        <button disabled={busy} onClick={() => void makeCard()}>
          生成素材图卡
        </button>
      </section>
      <section className="cc-col">
        <h3>2 候选与工作稿</h3>
        <button disabled={busy} onClick={generate}>
          基于输入生成候选
        </button>
        {candidates.map((c) => (
          <div key={c.id} className="cc-candidate">
            <b>{c.label}</b>
            <pre>{c.body.slice(0, 300)}</pre>
            <button onClick={() => setBody(c.body)}>采纳到工作稿</button>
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
                  defaultValue={fieldsOf(s.id).tags.join(',')}
                  onChange={(e) =>
                    setFields((f) => ({
                      ...f,
                      [s.id]: { ...fieldsOf(s.id), tags: parseTags(e.target.value) },
                    }))
                  }
                />
                <button
                  onClick={() =>
                    setFields((f) => ({ ...f, [s.id]: autoFillPlatform(s, fieldsOf(s.id), body) }))
                  }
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
      {message && (
        <div className="cc-message" role="status">
          {message}
        </div>
      )}
    </div>
  )
}
