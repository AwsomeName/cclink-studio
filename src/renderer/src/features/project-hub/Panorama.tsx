import { useEffect, useMemo, useRef, useState } from 'react'
import { journalBrief as brief, type JournalDay, type JournalNode } from '@shared/hub-journal'
import { MarkdownEditor } from '../../components/workbench/MarkdownEditor'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { useToastStore } from '../../components/common/Toast'
import { copyTextToClipboard } from '../../utils/clipboard'
import { ReadonlyMarkdownDocument } from '../markdown/markdown-document-view'
import { resolveMarkdownImageSource } from '../markdown/markdown-image-source'
import { loadMarkdownImageBlob } from '../markdown/markdown-image-clipboard'
import { useHub } from './hub-context'
import { JournalSources, JournalChanges } from './JournalChanges'
import { journalPlans, journalAiWrites } from './journal-increments'
import {
  revealJournalLine,
  revealJournalText,
  saveJournalDocument,
  useJournalRulesText,
  useJournalText,
} from './journal-document'
import type { JournalPanel } from './use-panorama'

const titles: Record<Exclude<JournalPanel, 'doc' | 'rules'>, string> = {
  today: '今日工作',
  changes: '查看变化',
  sources: '更新依据',
  source: '查看原文',
}

async function imageUrl(path: string) {
  const blob = await loadMarkdownImageBlob(path)
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(blob)
  })
}

/** The file name at the left of both today's and a past day's toolbar. */
function FileName({ name, note }: { name: string; note?: string }) {
  return (
    <span className="diary-day-nav">
      <b>{name}</b>
      {note && <span className="toolbar-save-state">{note}</span>}
    </span>
  )
}

/** A past day: the shared Markdown rendering without any write path. */
function PastDay({
  title,
  path,
  source,
  beforeTools,
  extra,
}: {
  title: string
  path?: string
  source: string
  beforeTools?: React.ReactNode
  extra: React.ReactNode
}) {
  const { panorama: p } = useHub()
  const resources = useMemo(
    () => ({
      resolve: (href: string) => (path && href ? resolveMarkdownImageSource(href, path) : null),
      image: imageUrl,
      open: (target: string) =>
        useToastStore.getState().show('历史文档只读，请在文件中打开：' + target, 'info'),
    }),
    [path],
  )
  return (
    <div className="markdown-editor-wrapper">
      <ReadonlyMarkdownDocument
        title={title}
        source={source}
        resources={resources}
        onSource={() => p.setPanel('source')}
        renderToolbar={(tools) => (
          <div className="editor-toolbar compact">
            <FileName name={title} note="历史只读" />
            <div className="toolbar-trailing">
              {beforeTools}
              {tools}
              {extra}
            </div>
          </div>
        )}
      />
    </div>
  )
}

/** Segmented toggle fixed right before the save control: switches Content and Generation Rules. */
function JournalModeSwitch({
  panel,
  hasRules,
  customized,
  onSelect,
}: {
  panel: JournalPanel
  hasRules: boolean
  customized: boolean
  onSelect: (next: 'doc' | 'rules') => void
}) {
  if (!hasRules) return null
  const isRules = panel === 'rules'
  return (
    <div className="pj-mode-switch" role="group" aria-label="切换内容与生成规则">
      <button type="button" aria-pressed={!isRules} onClick={() => onSelect('doc')}>
        内容
      </button>
      <button
        type="button"
        aria-pressed={isRules}
        title="编辑生成规则.md（控制分组排序、模板与 AI 整理方式）"
        onClick={() => onSelect('rules')}
      >
        规则
        {customized && <span className="pj-rule-dot" aria-label="已自定义" />}
      </button>
    </div>
  )
}

function MoreMenu({ day, editable }: { day?: JournalDay; editable: boolean }) {
  const { panorama: p, load, busy, setShow } = useHub()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const failed = day?.sources.some((s) => s.status === '读取失败')
  function item(label: string, run: () => void, disabled = false) {
    return (
      <button
        type="button"
        role="menuitem"
        className="page-bar-menu-item"
        disabled={disabled}
        onClick={() => {
          setOpen(false)
          run()
        }}
      >
        {label}
      </button>
    )
  }
  return (
    <>
      <button
        type="button"
        ref={anchor}
        title="更多"
        aria-label="更多"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        •••
      </button>
      <FloatingSurface
        anchorRef={anchor}
        open={open}
        placement="bottom-end"
        className="page-bar-overflow-menu"
        role="menu"
        onRequestClose={() => setOpen(false)}
      >
        {item(titles.today, () => p.setPanel('today'), !day)}
        {item(titles.sources + (failed ? ' · 异常' : ''), () => p.setPanel('sources'), !day)}
        {item(titles.changes, () => p.setPanel('changes'))}
        {item(titles.source, () => p.setPanel('source'))}
        {p.view?.rulesPath &&
          item('恢复默认生成规则', () => void p.resetRules(), p.saving || p.collecting)}
        {(p.panel === 'rules' ? p.view?.rulesPath : p.view?.markdownPath) &&
          item('显示文件位置', () => {
            const target =
              p.panel === 'rules' && p.view?.rulesPath ? p.view.rulesPath : p.view!.markdownPath!
            void window.cclinkStudio.fs
              .revealLocalPath(target)
              .catch(() =>
                useToastStore.getState().show('无法定位文件，请检查文件是否存在', 'error'),
              )
          })}
        <div className="page-bar-menu-divider" role="separator" />
        {(editable || p.panel === 'rules') &&
          !!p.view?.policy.repos.length &&
          item(
            p.collecting
              ? p.view.policy.ai
                ? '正在采集并由 AI 整理…'
                : '正在读取提交…'
              : p.view.policy.ai
                ? 'AI 整理今日文档'
                : '重新读取提交',
            () =>
              void (p.panel === 'rules' ? p.collectFromRules() : p.collect(p.view!, true)),
            p.collecting || (p.panel !== 'rules' && !day),
          )}
        {item('刷新汇总资料', () => void load('refresh'), busy)}
        {item('数据来源', () => setShow(true))}
      </FloatingSurface>
    </>
  )
}

/** AI advice on one recorded plan. The result is only copied; the user decides what to write. */
function PlanAdvice({ day, node }: { day: JournalDay; node: JournalNode }) {
  const { panorama: p } = useHub()
  const [instruction, write] = useState('')
  const [suggestion, propose] = useState('')
  return (
    <details>
      <summary>用自然语言调整计划</summary>
      <p>仅将这条汇总资料的名称、计划和本次要求发送给当前 Agent 模型，不会改动正文。</p>
      <textarea
        aria-label={node.title + ' 调整要求'}
        rows={2}
        maxLength={1500}
        value={instruction}
        onChange={(e) => {
          write(e.target.value)
          propose('')
        }}
        placeholder="例如把试装推迟到周五，先核对尺寸"
      />
      <button
        disabled={!instruction.trim() || p.saving}
        onClick={async () => {
          const v = await p.change({
            kind: 'suggest',
            date: day.date,
            revision: day.revision,
            id: node.id,
            plan: node.plan,
            instruction,
          })
          propose(v?.suggestion ?? '')
        }}
      >
        {p.saving ? '处理中…' : '生成修改建议'}
      </button>
      {suggestion && (
        <>
          <p>{suggestion}</p>
          <button
            onClick={() =>
              void copyTextToClipboard(suggestion).then(
                () => useToastStore.getState().show('已复制，可粘贴到正文', 'success'),
                () => useToastStore.getState().show('复制失败，请手动选择', 'error'),
              )
            }
          >
            复制建议
          </button>
        </>
      )}
    </details>
  )
}

function TodayWork({
  day,
  text,
  editable,
  evidence,
}: {
  day: JournalDay
  text: string
  editable: boolean
  evidence: (id: string) => void
}) {
  const { panorama: p } = useHub()
  const rows = useMemo(() => journalPlans(text, day), [text, day])
  const active = day.sources.filter((s) => s.status === '有更新' || s.status === '部分记录')
  return (
    <>
      <h3>正文中的计划 · {rows.length}</h3>
      {!rows.length && <p>在项目标题下的三列表格里写入计划，即可在这里查看。</p>}
      {rows.map((row) => (
        <article key={row.line}>
          <button
            className="pj-queue"
            onClick={() => {
              p.setPanel('doc')
              revealJournalLine(text, row.line)
            }}
            title="在正文中定位"
          >
            <b>
              {row.group} / {row.name}
            </b>
            <span>{row.plan}</span>
          </button>
          {editable && row.node && <PlanAdvice day={day} node={row.node} />}
        </article>
      ))}
      <h3>本次新增提交 · {active.length} 个仓库</h3>
      {active.map((s) => (
        <button key={s.repo} onClick={() => evidence(s.projects[0])}>
          {s.repo} · {brief(s) || s.detail}
        </button>
      ))}
      {!active.length && <p>没有新增提交记录，读取范围和状态请查看更新依据。</p>}
    </>
  )
}

export function ProjectJournal() {
  const { panorama: p, research, load, busy, setShow } = useHub()
  const sourceKey = research?.data.repository ?? research?.data.directory ?? 'local'
  const [dismissedSource, setDismissedSource] = useState('')
  const setupDismissed = dismissedSource === sourceKey
  return (
    <div className="pj-page" aria-label="项目文档">
      {p.message && (
        <div className="pj pj-message" role="alert">
          {p.message}
          <button disabled={busy} onClick={() => void (!research ? load('read') : p.retry())}>
            重新读取
          </button>
          {!research && <button onClick={() => setShow(true)}>数据来源</button>}
        </div>
      )}
      {p.pendingSynthesis && !p.collecting && (
        <div className="pj pj-message" role="status">
          AI 已生成今日综合整理结果，因当时正在编辑或已切离正文而未自动覆盖。
          <button onClick={() => void p.applyPendingSynthesis()}>应用整理结果</button>
          <button onClick={p.dismissPendingSynthesis}>暂不应用</button>
        </div>
      )}
      {p.pendingEvidence && !p.pendingSynthesis && !p.message && (
        <div className="pj pj-message" role="status">
          离开正文期间收到了提交记录，未自动修改正文。
          <button
            onClick={() => {
              p.setPanel('sources')
              p.dismissEvidence()
            }}
          >
            查看更新依据
          </button>
          <button onClick={p.dismissEvidence}>关闭提示</button>
        </div>
      )}
      {p.view ? (
        <JournalBody
          key={p.selected}
          setupDismissed={setupDismissed}
          onDismissSetup={() => setDismissedSource(sourceKey)}
        />
      ) : (
        !p.message && <p className="pj-empty">正在打开当天文档…</p>
      )}
    </div>
  )
}

function JournalBody({
  setupDismissed,
  onDismissSetup,
}: {
  setupDismissed: boolean
  onDismissSetup: () => void
}) {
  const { panorama: p } = useHub()
  const v = p.view!
  const { day, markdownPath: path } = v
  const { panel, setPanel } = p
  const editable = p.selected === v.today
  const text = useJournalText(v, p.selected)
  const rulesText = useJournalRulesText(v)
  const [focus, choose] = useState('')
  // Closing the page or changing tabs also writes the text; a failed write keeps its draft.
  useEffect(() => {
    if (!editable || !path) return
    return () => void saveJournalDocument(path)
  }, [editable, path])
  useEffect(() => {
    if (!v.rulesPath) return
    return () => void saveJournalDocument(v.rulesPath)
  }, [v.rulesPath])
  function jump(title: string) {
    setPanel('doc')
    revealJournalText(title)
  }
  function evidence(id: string) {
    choose(id)
    setPanel('sources')
  }
  const name = path?.split(/[\\/]/).at(-1) ?? p.selected + '.md'
  const normalizeRules = (raw: string) =>
    raw
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .trim()
  const rulesCustomized =
    v.defaultRulesMarkdown !== undefined
      ? normalizeRules(rulesText) !== normalizeRules(v.defaultRulesMarkdown)
      : Boolean(v.rulesCustomized)
  const modeSwitch = (
    <JournalModeSwitch
      panel={panel}
      hasRules={Boolean(v.rulesPath)}
      customized={rulesCustomized}
      onSelect={(next) => setPanel(next)}
    />
  )
  // Show provenance when AI synthesized today's document (and it was applied) or wrote an AI-labelled progress item.
  const aiWritten = useMemo(() => {
    if (!editable || !day) return undefined
    if (day.synthesis?.status === 'applied' && !p.pendingSynthesis) {
      const repo = day.synthesis.repos[0]
      const matched = day.sources.find((s) => s.repo === repo) ?? day.sources[0]
      return { projectId: matched?.projects[0] ?? '' }
    }
    const cell = journalAiWrites(text, day)[0]
    return cell ? { projectId: cell.projects[0] ?? '' } : undefined
  }, [editable, day, text, p.pendingSynthesis])
  const needsSetup =
    editable &&
    panel === 'doc' &&
    !!day &&
    day.sources.length > 0 &&
    v.policy.repos.length === 0 &&
    !p.collecting &&
    !setupDismissed
  const more = (
    <>
      {aiWritten && (
        <button
          type="button"
          className="toolbar-context-command"
          title="查看 AI 更新依据"
          onClick={() => evidence(aiWritten.projectId)}
        >
          AI 更新
        </button>
      )}
      <MoreMenu day={day} editable={editable} />
    </>
  )
  const rulesExtra = (
    <>
      {v.policy.repos.length > 0 && (
        <button
          type="button"
          className="toolbar-context-command pj-rules-run"
          disabled={p.collecting}
          title={
            v.policy.ai
              ? '保存当前规则并按最新规则重新整理今日文档'
              : '重新读取已授权仓库提交（尚未开启 AI 整理）'
          }
          onClick={() => void p.collectFromRules()}
        >
          {p.collecting ? '整理中…' : v.policy.ai ? '整理今日' : '读取提交'}
        </button>
      )}
      <MoreMenu day={day} editable={editable} />
    </>
  )
  const shown = panel === 'doc' || (!day && (panel === 'today' || panel === 'sources'))
  const showingRules = panel === 'rules' && Boolean(v.rulesPath)
  return (
    <>
      {editable && p.collecting && (
        <div className="pj pj-message" role="status">
          {v.policy.ai
            ? '正在读取各仓库近期提交变更与文档，并由 AI 综合整理今日文档…'
            : '正在读取各仓库近期提交变更与文档…'}
        </div>
      )}
      {needsSetup && (
        <div className="pj pj-message" role="status">
          当前仅展示汇总资料底稿，尚未启用各仓库近期提交变更与文档的 AI 综合整理。
          <button onClick={() => setPanel('sources')}>配置读取范围</button>
          <button onClick={onDismissSetup}>暂不提示</button>
        </div>
      )}
      <div className="diary-today-editor pj-doc" data-document={path} hidden={!shown}>
        {editable && path ? (
          <MarkdownEditor
            key={path}
            filePath={path}
            tabId={'journal:' + path}
            compact
            toolbarLead={<FileName name={name} />}
            toolbarBeforeSave={modeSwitch}
            toolbarExtra={more}
          />
        ) : !editable && v.markdown !== undefined ? (
          <PastDay
            title={name}
            path={path}
            source={v.markdown}
            beforeTools={modeSwitch}
            extra={more}
          />
        ) : (
          <>
            <div className="editor-toolbar compact">
              <div className="toolbar-trailing">
                {modeSwitch}
                {more}
              </div>
            </div>
            <p className="pj-empty">
              {editable
                ? '当天的文档尚未就绪。'
                : p.selected + ' 没有记录，请从左侧日历选择有标记的日期。'}
              {editable && (
                <button className="hub-btn" onClick={() => void p.select(p.selected, false)}>
                  重新读取
                </button>
              )}
            </p>
          </>
        )}
      </div>
      {showingRules && v.rulesPath && (
        <div className="diary-today-editor pj-doc pj-rules-doc" data-document={v.rulesPath}>
          <MarkdownEditor
            key={v.rulesPath}
            filePath={v.rulesPath}
            tabId={'journal-rules:' + v.rulesPath}
            compact
            toolbarLead={<FileName name="生成规则.md" />}
            toolbarBeforeSave={modeSwitch}
            toolbarExtra={rulesExtra}
          />
          <div className="pj pj-rules-banner" role="note">
            <span>
              控制项目文档的分组顺序、结构模板与 AI
              整理方式；仓库读取权限仍在「更新依据」单独授权。也可直接让右侧 Agent 修改。
            </span>
            <span className="pj-rules-banner-actions">
              {day && (
                <button type="button" onClick={() => setPanel('sources')}>
                  仓库授权 ({v.policy.repos.length})
                </button>
              )}
              <button
                type="button"
                disabled={p.saving || p.collecting}
                onClick={() => void p.resetRules()}
              >
                恢复默认
              </button>
            </span>
          </div>
        </div>
      )}
      {!shown && !showingRules && (
        <div className="pj pj-panel" key={panel}>
          <div className="pj-bar pj-tools">
            <button onClick={() => setPanel('doc')}>‹ 返回正文</button>
            <b>
              {panel !== 'rules' ? titles[panel] : '生成规则'} · {p.selected}
            </b>
            <span className="hub-grow" />
            {panel === 'sources' && editable && v.policy.repos.length > 0 && (
              <button disabled={p.collecting} onClick={() => void p.collect(v, true)}>
                {p.collecting
                  ? v.policy.ai
                    ? '正在采集并由 AI 整理…'
                    : '正在读取提交…'
                  : v.policy.ai
                    ? 'AI 整理今日文档'
                    : '重新读取提交'}
              </button>
            )}
          </div>
          {panel === 'source' ? (
            <pre>{text || '空文件'}</pre>
          ) : panel === 'changes' ? (
            <JournalChanges day={day} view={v} text={text} evidence={evidence} />
          ) : panel === 'sources' && day ? (
            <JournalSources
              key={focus}
              day={day}
              view={v}
              jump={jump}
              focus={focus || day.sources[0]?.projects[0] || day.reports[0]?.id || ''}
            />
          ) : (
            day && <TodayWork day={day} text={text} editable={editable} evidence={evidence} />
          )}
        </div>
      )}
    </>
  )
}
