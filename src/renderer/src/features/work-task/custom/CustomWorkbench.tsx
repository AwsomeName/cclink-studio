import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { WorkTaskListItemDto, WorkTaskSnapshotDto } from '@shared/ipc/work-task'
import type { Tab } from '../../../types'
import { useTabStore, useWorkspaceStore } from '../../../stores'
import { useToastStore } from '../../../components/common/Toast'
import {
  freshReview,
  reviewReport,
  type ModeRules,
  type ModeVersion,
  type Review,
} from '@shared/work-task/custom-review'
import {
  useLibrary,
  useReviewPanels,
  openSetup,
  resume,
  memoryKey,
  revealReview,
  inRoot,
  updateRecipe,
} from './mode-library'
import { sample, makeInput, template } from './review-tools'
import { ReviewBoard, StartReview } from './ReviewBoard'
import { ReviewChat } from './ReviewChat'
import { openWorkTaskTab } from '../work-task-actions'
import './custom-work.css'

type Props = { tab: Tab; snapshot?: WorkTaskSnapshotDto }
export function CustomWorkbench(props: Props) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  if (
    ref.kind !== 'local' ||
    (props.tab.workspaceRef?.kind === 'local' && props.tab.workspaceRef.path !== ref.path)
  )
    return <p>请在原本地项目打开。</p>
  return <Workbench key={ref.path} root={ref.path} {...props} />
}

function Example({ mode }: { mode: ModeVersion }) {
  const [value, set] = useState(() =>
    freshReview(makeInput(mode, sample(mode.rules), '内置示例', '')),
  )
  return (
    <ReviewBoard demo title="示例" value={value} busy={false} change={set} confirm={() => {}} />
  )
}
function download(name: string, text: string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  link.href = url
  link.download = name.replace(/[/\\:*?"<>|]/g, '-') + '.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
function Workbench({ root, tab, snapshot }: Props & { root: string }) {
  const props = snapshot?.document?.properties,
    original = props?.custom
  const path = snapshot?.path
  const draft = tab.workTaskDraft
  const modes = useLibrary(root)
  const id = original?.input.mode.id ?? draft?.recipeId
  const recipe = modes.find((m) => m.id === id)
  const active = recipe?.active ?? 0
  const rules = recipe?.versions[active - 1]
  const mode: ModeVersion | undefined = rules && id ? { id, version: active, rules } : undefined
  const [design, setDesign] = useState(!original && !draft?.newReview)
  const [jobs, setJobs] = useState<WorkTaskListItemDto[]>([])
  const [value, setValue] = useState(original)
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [saving, saveStatus] = useState(false)
  const [name, setName] = useState(''),
    [output, setOutput] = useState('行动清单')
  const [history, showHistory] = useState(false)
  const { left, right } = useReviewPanels()
  const title = props?.title ?? mode?.rules.name ?? '通用基础版'
  const frozen = !!props && props.status !== 'draft'
  const api = window.cclinkStudio.workTask
  const ref = useRef({
    hash: snapshot?.hash,
    queued: undefined as Review | undefined,
    saving: false,
    failed: false,
  })
  const mounted = useRef(true)
  const current = () =>
    mounted.current && inRoot(root) && useTabStore.getState().activeTabId === tab.id
  useLayoutEffect(() => {
    mounted.current = true
    useReviewPanels.setState({ owner: tab.id, returnToWork: () => setDesign(false) })
    revealReview()
    return () => {
      mounted.current = false
      if (useReviewPanels.getState().owner === tab.id)
        useReviewPanels.setState({
          owner: undefined,
          name: undefined,
          recipeId: undefined,
          returnToWork: undefined,
        })
    }
  }, [root, tab.id])
  useEffect(() => {
    if (props && id) localStorage.setItem(memoryKey(root, 'last', id), props.id)
  }, [props?.id, id, root])
  useEffect(() => {
    const name = rules?.name ?? original?.input.mode.rules.name ?? '新建工作模式'
    useReviewPanels.setState({ name, recipeId: id })
    if (!props)
      useTabStore
        .getState()
        .updateTabTitle(tab.id, mode ? (design ? '定制 · ' : '新建 · ') + name : '新建工作模式')
  }, [rules?.name, tab.id, design, props?.id, id])
  useEffect(() => {
    let seq = 0
    const load = async () => {
      const n = ++seq
      const result = await api.list()
      if (n !== seq) return
      if (result.success) setJobs(result.data.filter((t) => t.customMode?.id === id && !!id))
      else fail(result.error)
    }
    void load()
    const off = api.onChanged((changed) => {
      if (root === changed) void load()
    })
    return () => {
      seq++
      off()
    }
  }, [root, id])
  useEffect(() => {
    if (!original || !snapshot || ref.current.saving || ref.current.failed) return
    if (ref.current.hash !== snapshot.hash) {
      ref.current.hash = snapshot.hash
      setValue(original)
    }
  }, [snapshot?.hash])
  function showError(e: unknown) {
    const message = e instanceof Error ? e.message : '操作失败，请重试'
    if (current()) fail(message)
    else useToastStore.getState().show(message, 'error')
  }
  async function persist(next: Review) {
    if (!path || frozen || busy) return
    const pending = ref.current
    setValue(next)
    pending.queued = next
    if (pending.saving || pending.failed) return
    pending.saving = true
    saveStatus(true)
    try {
      while (pending.queued) {
        const writing = pending.queued
        pending.queued = undefined
        const result = await api.review({
          root,
          kind: 'save',
          path,
          expectedHash: pending.hash!,
          progress: writing.progress,
        })
        if (!result.success) throw Error(result.error)
        pending.hash = result.data.hash
      }
    } catch (e) {
      pending.failed = true
      showError(e)
    } finally {
      pending.saving = false
      saveStatus(false)
    }
  }
  async function create(title: string, input: Review['input']) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const result = await api.review({ kind: 'create', title, root, input })
      if (!result.success) throw Error(result.error)
      if (!current()) return
      openWorkTaskTab(result.data.path, title)
      useTabStore.getState().closeTab(tab.id)
    } catch (e) {
      showError(e)
    } finally {
      wait(false)
    }
  }
  async function complete() {
    if (!path || busy || ref.current.saving || ref.current.failed || !ref.current.hash) return
    wait(true)
    fail('')
    try {
      const result = await api.complete({ path, reviewHash: ref.current.hash })
      if (!result.success) throw Error(result.error)
      if (current())
        useToastStore
          .getState()
          .show(
            result.data.commit
              ? '已确认并提交 ' + result.data.commit.slice(0, 8)
              : '成果已保存到工作文件。' + result.data.commitMessage,
            'info',
          )
    } catch (e) {
      showError(e)
    } finally {
      wait(false)
    }
  }
  function apply(edit: ModeRules | number) {
    const modeId = id ?? crypto.randomUUID()
    const updated = updateRecipe(root, recipe, modeId, edit)
    if (!id) {
      const old = memoryKey(root, 'designer', 'new')
      const next = memoryKey(root, 'designer', modeId)
      const saved = localStorage.getItem(old)
      if (saved) localStorage.setItem(next, saved)
      openSetup(updated.id)
      useTabStore.getState().closeTab(tab.id)
      localStorage.removeItem(old)
    }
    showHistory(false)
    fail('')
    return modeId
  }
  const act = (edit: ModeRules | number) => {
    try {
      apply(edit)
    } catch (e) {
      showError(e)
    }
  }
  const viewRules = design ? rules : (value?.input.mode.rules ?? rules)
  const requestNew = () => (draft?.newReview ? setDesign(false) : openSetup(id, true))
  const count = value?.progress.items.filter((x) => x.picked).length ?? 0
  const editable = !frozen && !busy && !ref.current.failed
  const conversationId = design ? (id ?? 'new') : props?.id
  const leftPane = (
    <div className="rv rv-left">
      <h2>{rules?.name ?? original?.input.mode.rules.name ?? '通用基础版'}</h2>
      {mode && (
        <button className="primary" onClick={requestNew}>
          ＋ 新建工作
        </button>
      )}
      <button aria-pressed={design} onClick={() => setDesign(true)}>
        定制模式
      </button>
      <h3>本模式的工作</h3>
      {jobs.map((t) => (
        <button
          key={t.path}
          aria-pressed={!design && path === t.path}
          onClick={() => {
            if (path === t.path) setDesign(false)
            else openWorkTaskTab(t.path, t.title)
          }}
        >
          <b>{t.title}</b>
          <small>
            V{t.customMode?.version} ·{' '}
            {t.status === 'done' ? '已确认' : t.status === 'dropped' ? '已放弃' : '进行中'} ·{' '}
            {path === t.path && value?.input.mode.rules.kind === 'quote' ? '入围' : '已选'}{' '}
            {t.path === path ? count : t.customMode?.picked}
          </small>
        </button>
      ))}
      {!jobs.length && <p>新建工作后在这里切换。示例不会写入项目。</p>}
      <h3>我的模式</h3>
      {modes.map((m) => (
        <button
          key={m.id}
          onClick={() => {
            if (id === m.id && original) setDesign(false)
            else void resume(root, m)
          }}
        >
          {(m.versions[m.active - 1] ?? m.versions.at(-1)!).name}
          <small>{m.active ? 'V' + m.active : '已停用'}</small>
        </button>
      ))}
      <button onClick={() => openSetup()}>＋ 新建工作模式</button>
    </div>
  )
  return (
    <>
      {left && createPortal(leftPane, left)}
      {right &&
        createPortal(
          conversationId ? (
            <ReviewChat
              key={(design ? 'mode' : 'job') + conversationId}
              root={root}
              id={conversationId}
              design={design}
              rules={viewRules}
              review={design ? undefined : value}
              change={persist}
              apply={apply}
              finish={!editable}
              toggle={setDesign}
              hasJob={!!value}
              version={value?.input.mode.version ?? active}
            />
          ) : (
            <div className="rv rv-left">
              <h2>工作对话</h2>
              <p>创建工作后，助手只处理本次资料和要求。</p>
              <button onClick={() => setDesign(true)}>定制模式</button>
            </div>
          ),
          right,
        )}
      <section className="rv rv-main" aria-label="自定义工作区">
        <div className="rv-body">
          <div className="rv-row">
            <small>
              {design
                ? '定制模式 · 仅影响新工作'
                : '工作对话 · ' + (value ? '本次工作' : '填写资料')}
            </small>
            <button onClick={revealReview}>显示两侧面板</button>
          </div>
          <div className="rv-row">
            <h1>{design ? (rules?.name ?? '通用基础版') : title}</h1>
            {viewRules && (
              <strong>V{design ? active : (value?.input.mode.version ?? active)}</strong>
            )}
            {design && original && <button onClick={() => setDesign(false)}>返回工作</button>}
            {design && mode && (
              <button className="primary" onClick={requestNew}>
                新建工作
              </button>
            )}
            {!design && <button onClick={() => setDesign(true)}>定制模式</button>}
          </div>
          {error && <p role="alert">{error}</p>}
          {ref.current.failed && (
            <div className="rv-card">
              自动保存已停止。可先下载草稿，再重新读取磁盘版本。
              <button
                onClick={() => value && download(title + '-草稿', reviewReport(title, value))}
              >
                下载草稿
              </button>
              <button
                onClick={async () => {
                  if (!path) return
                  const result = await api.read({ path })
                  if (result.success && result.data.document?.properties.custom) {
                    ref.current = {
                      hash: result.data.hash,
                      saving: false,
                      failed: false,
                      queued: undefined,
                    }
                    setValue(result.data.document.properties.custom)
                    fail('')
                  } else fail('请重新打开任务文件')
                }}
              >
                放弃本地修改并重读
              </button>
            </div>
          )}
          {design && recipe && (
            <div className="rv-row">
              <button
                disabled={!active}
                onClick={() => act(recipe.parents?.[active - 1] ?? active - 1)}
              >
                撤销
              </button>
              <button onClick={() => showHistory(!history)}>版本记录</button>
              {history &&
                recipe.versions.map((v, i) => (
                  <button disabled={active === i + 1} key={i} onClick={() => act(i + 1)}>
                    恢复 V{i + 1} · {v.name}
                  </button>
                ))}
              {!active && <button onClick={() => act(recipe.versions.length)}>恢复最近版本</button>}
            </div>
          )}
          {viewRules && (
            <div className="rv-summary">
              <b>{viewRules.output}</b>
              <p>{viewRules.instructions}</p>
              <small>
                {viewRules.fields.map((f) => f.name + (f.required ? '（必填）' : '')).join(' / ')}
              </small>
            </div>
          )}
          {design ? (
            mode ? (
              <Example key={mode.id + active} mode={mode} />
            ) : recipe ? (
              <p>已退回基础版。历史工作仍可打开，恢复一个版本即可新建。</p>
            ) : (
              <div className="rv-card">
                <h2>你想怎样处理一批资料？</h2>
                <p>
                  在右侧描述流程，或用下方示例开始。可自定义逐条评审、分组、字段及成果，或用报价和交期筛选厂家。
                </p>
                <div className="rv-grid">
                  <button onClick={() => act(template('quote'))}>
                    <b>供应商比选</b>
                    <p>比较单价和交期，在散点图上选出入围厂家。</p>
                  </button>
                  <button onClick={() => act(template('fit'))}>
                    <b>试戴反馈复盘</b>
                    <p>按镜架部位核对反馈，整理改进清单。</p>
                  </button>
                </div>
                <h3>自建逐条评审</h3>
                <label>
                  模式名称
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={48}
                    placeholder="例如 周会复盘"
                  />
                </label>
                <label>
                  成果名称
                  <input
                    value={output}
                    onChange={(e) => setOutput(e.target.value)}
                    maxLength={48}
                  />
                </label>
                <button
                  className="primary"
                  disabled={!name.trim() || !output.trim()}
                  onClick={() =>
                    act({ ...template('review'), name: name.trim(), output: output.trim() })
                  }
                >
                  创建并启用
                </button>
              </div>
            )
          ) : value ? (
            <>
              <p>
                {frozen
                  ? '已锁定'
                  : saving
                    ? '正在保存…'
                    : ref.current.failed
                      ? '保存失败'
                      : '进度已保存'}{' '}
                · {snapshot?.relativePath}
              </p>
              {value.input.request && <p>本次备注 · {value.input.request}</p>}
              {active !== value.input.mode.version && (
                <p>本工作继续使用原有规则，后续定制不影响本次结果。</p>
              )}
              {frozen ? (
                <div className="rv-card">
                  <h2>{props?.status === 'done' ? '已确认成果' : '只读'}</h2>
                  <button onClick={() => download(title, reviewReport(title, value))}>
                    下载 Markdown
                  </button>
                  <pre>{reviewReport(title, value)}</pre>
                </div>
              ) : (
                <ReviewBoard
                  value={value}
                  title={title}
                  change={persist}
                  confirm={complete}
                  busy={busy || saving || ref.current.failed}
                />
              )}
            </>
          ) : mode && draft ? (
            <StartReview
              formKey={draft}
              key={mode.id + active}
              mode={mode}
              create={create}
              busy={busy}
            />
          ) : (
            <p>此模式尚未启用，请先定制。</p>
          )}
        </div>
      </section>
    </>
  )
}
