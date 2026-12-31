import type { TaskResult } from '@shared/ipc/task-common'
import type { DesignDocument } from '@shared/cad/product-design/design-document'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FsDirEntry } from '@shared/ipc/fs'
import { instanceName, type AssemblyInstance } from '@shared/cad/product-design/assembly'
import { savedSteps } from '@shared/cad/speaker-fit'
import { useTabStore, useWorkspaceStore } from '../../../stores'
import {
  openNewWorkTaskForm,
  openWorkTaskTab,
  projectRelativePath,
} from '../../task-tabs/task-actions'
import { PartViewer } from './PartEdit'
import { emptyFixture } from './SpeakerFitPanel'
import {
  inspectFiles,
  restoreAssembly,
  useAssemblyView,
  type Point,
  type AssemblyMesh,
} from './assembly-view'
import './product-assembly.css'

const roles = { target: '修改件', reference: '只读', display: '仅看' }
const axes = ['X', 'Y', 'Z'] as const
const full = (root: string, path: string) => root.replace(/\/+$/, '') + '/' + path

function SourceTree({
  root,
  paths,
  choose,
  dir = root,
}: {
  root: string
  paths: string[]
  choose: (paths: string[]) => void
  dir?: string
}) {
  const [entries, setEntries] = useState<FsDirEntry[]>([])
  const [expanded, setExpanded] = useState<string[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let closed = false
    void window.cclinkStudio.fs.readDir(dir).then(
      (es) => {
        if (!closed)
          setEntries(
            es.filter(
              (e) =>
                !e.symbolicLink &&
                !e.name.startsWith('.') &&
                (e.type === 'directory' || /\.ste?p$/i.test(e.name)),
            ),
          )
      },
      (e) => {
        if (!closed) setError(String(e))
      },
    )
    return () => {
      closed = true
    }
  }, [dir])
  const local = entries
    .filter((e) => e.type === 'file')
    .map((e) => projectRelativePath(root, e.path)!)
  return (
    <div className="assembly-tree">
      {error && <p role="alert">{error}</p>}
      {local.length > 1 && (
        <button onClick={() => choose([...new Set([...paths, ...local])])}>
          全选本层 {local.length} 个 STEP
        </button>
      )}
      {entries.map((e) => {
        const path = projectRelativePath(root, e.path)
        if (!path) return null
        const open = expanded.includes(path)
        return e.type === 'directory' ? (
          <div key={path}>
            <button
              aria-expanded={open}
              onClick={() =>
                setExpanded(open ? expanded.filter((p) => p !== path) : [...expanded, path])
              }
            >
              {open ? '▾' : '▸'} {e.name}
            </button>
            {open && <SourceTree dir={e.path} root={root} paths={paths} choose={choose} />}
          </div>
        ) : (
          <label key={path}>
            <input
              type="checkbox"
              checked={paths.includes(path)}
              onChange={(ev) =>
                choose(ev.target.checked ? [...paths, path] : paths.filter((p) => p !== path))
              }
            />
            {e.name}
          </label>
        )
      })}
    </div>
  )
}

export function ProductSetup({
  root,
  initial,
  close,
}: {
  root: string
  initial?: AssemblyInstance[]
  close: () => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const [paths, choose] = useState([...new Set(initial?.map((i) => i.path))])
  const [models, setModels] = useState<AssemblyMesh[]>([])
  const [selected, select] = useState(0)
  const [step, setStep] = useState(0)
  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [exploded, explode] = useState(false)
  const [isolate, setIsolate] = useState(false)
  const [anchor, setAnchor] = useState<{ index: number; point: Point } | null>(null)
  const [align, setAlign] = useState(false)
  const [reframe, setReframe] = useState(0)
  const alive = useRef(false)
  const item = models[selected]
  const target = models.find((m) => m.role === 'target')
  const patch = (index: number, values: Partial<AssemblyInstance>) =>
    setModels((rows) => rows.map((r, i) => (i === index ? { ...r, ...values } : r)))
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const preview = (existing?: AssemblyInstance[]) =>
    run(async () => {
      const result = existing
        ? await restoreAssembly(root, existing, () => !alive.current)
        : await inspectFiles(root, paths, () => !alive.current)
      if (!result.length) throw Error('请选择 STEP')
      setModels(result)
      select(result.findIndex((m) => m.role === 'target'))
      setStep(existing ? 2 : 1)
    })
  useEffect(() => {
    alive.current = true
    const el = modal.current!
    el.showModal()
    if (initial) void preview(initial)
    return () => {
      alive.current = false
      el.close()
    }
  }, [])
  function pick(index: number, point: Point) {
    if (align) {
      if (!anchor) {
        setAnchor({ index, point })
        select(index)
        return
      }
      if (index === anchor.index) {
        setError('请点另一个零件上的固定点')
        return
      }
      const moving = models[anchor.index]
      const offset = moving.offset.map(
        (v, i) =>
          v +
          point[axes[i].toLowerCase() as keyof Point] -
          anchor.point[axes[i].toLowerCase() as keyof Point],
      ) as AssemblyInstance['offset']
      patch(anchor.index, { offset })
      setAnchor(null)
      setAlign(false)
      setError('')
      return
    }
    select(index)
  }
  const start = () =>
    run(async () => {
      if (!target) return
      const assembly = models.map(({ path, solid, role, offset, rotation, hash, adopted }) => ({
        ...(adopted ? { adopted } : {}),
        path,
        solid,
        role,
        offset,
        rotation,
        hash,
      }))
      const result = await window.cclinkStudio.cad.designStep({
        kind: 'import',
        path: full(root, target.path),
        setup: {
          assembly,
          title: title.trim() || ('设计 · ' + instanceName(target)).slice(0, 100),
          goal: goal.trim() || '请根据我接下来发的要求修改目标副本，保持其他零件不变。',
        },
      })
      if (!result.success) throw Error(result.error)
      const current = useWorkspaceStore.getState().activeWorkspaceRef
      if (
        result.data.kind !== 'import' ||
        current.kind !== 'local' ||
        current.path !== root ||
        !alive.current
      )
        return
      close()
      openWorkTaskTab(result.data.path, result.data.title)
    })
  return createPortal(
    <dialog
      ref={modal}
      className="assembly-modal"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <strong>结构设计</strong>
        {['项目文件', '整机装配', '配置工作'].map((name, i) => (
          <span key={name} className={step === i ? 'current' : ''}>
            {i + 1}　{name}
          </span>
        ))}
        <button disabled={busy} onClick={close}>
          取消
        </button>
      </header>
      <section inert={busy}>
        <aside>
          {!step ? (
            <>
              <strong>项目文件 · {root.split('/').pop()}</strong>
              <SourceTree root={root} paths={paths} choose={choose} />
            </>
          ) : (
            <>
              <strong>整机 · {models.length} 件</strong>
              {models.map((m, i) => (
                <button
                  key={i}
                  title={m.path}
                  aria-pressed={i === selected}
                  onClick={() => select(i)}
                >
                  {instanceName(m)} {m.adopted && 'V' + m.adopted.version}{' '}
                  {step === 2 && roles[m.role]}
                </button>
              ))}
            </>
          )}
        </aside>
        <main>
          {!step ? (
            <div className="assembly-files">
              <h2>从项目选择 STEP</h2>
              <p>勾选已有总装，或多选散件。原件保留，开始工作后只修改指定副本。</p>
              {paths.map((p) => (
                <button key={p} onClick={() => choose(paths.filter((x) => x !== p))}>
                  {p}　×
                </button>
              ))}
            </div>
          ) : (
            <>
              <div className="assembly-tools">
                <button
                  aria-pressed={!exploded && !isolate}
                  onClick={() => {
                    explode(false)
                    setIsolate(false)
                  }}
                >
                  装配
                </button>
                <button
                  disabled={align}
                  aria-pressed={exploded}
                  onClick={() => {
                    explode(!exploded)
                    setIsolate(false)
                  }}
                >
                  分解
                </button>
                <button
                  disabled={align}
                  aria-pressed={isolate}
                  onClick={() => {
                    setIsolate(!isolate)
                    explode(false)
                  }}
                >
                  隔离
                </button>
                <button onClick={() => setReframe((v) => v + 1)}>适应视图</button>
                <small>{item.size.map((v) => +v.toFixed(2)).join(' × ')} mm · 源件外廓</small>
              </div>
              <PartViewer
                key={
                  reframe +
                  '-' +
                  (isolate ? 'isolated' + selected : exploded ? 'exploded' : 'assembly')
                }
                fixture={emptyFixture}
                current={null}
                ghost={null}
                solidBefore={null}
                picked={anchor?.point ?? null}
                onPick={() => {}}
                layer={{
                  meshes: models,
                  selected,
                  hidden: noHidden,
                  isolate,
                  exploded,
                  onSelect: pick,
                }}
              />
            </>
          )}
        </main>
        {step > 0 && (
          <aside>
            <strong>{instanceName(item)}</strong>
            <small>{item.path}</small>
            {step === 1 ? (
              <>
                <p>同坐标可直接继续。散件可调整位置，或通过两点平移对齐。</p>
                {(['rotation', 'offset'] as const).map((field) => (
                  <div key={field}>
                    <label>{field === 'offset' ? '平移 · mm' : '绕原点旋转 · °'}</label>
                    {axes.map((a, i) => (
                      <label key={a}>
                        {a}
                        <input
                          key={selected + '-' + item[field][i] + '-' + (align ? 'a' : 'b')}
                          disabled={align}
                          type="number"
                          step="any"
                          defaultValue={item[field][i]}
                          onBlur={(e) => {
                            const v = e.target.valueAsNumber
                            if (!Number.isFinite(v) || Math.abs(v) > 100000) {
                              e.target.value = String(item[field][i])
                              return
                            }
                            const tuple = item[field].slice() as AssemblyInstance['offset']
                            tuple[i] = v
                            patch(selected, { [field]: tuple })
                          }}
                        />
                      </label>
                    ))}
                  </div>
                ))}
                <button
                  onClick={() => {
                    setAnchor(null)
                    setAlign(!align)
                    explode(false)
                    setIsolate(false)
                    setError('')
                  }}
                >
                  {align ? '取消对齐' : '两点对齐'}
                </button>
                {align && <b>{anchor ? '点另一件上的固定点' : '点要移动的零件上的基准点'}</b>}
                <button
                  disabled={align}
                  onClick={() => patch(selected, { offset: [0, 0, 0], rotation: [0, 0, 0] })}
                >
                  恢复原位
                </button>
              </>
            ) : (
              <>
                <button
                  disabled={item.role === 'target'}
                  onClick={() =>
                    setModels((ms) =>
                      ms.map((m, i) => ({
                        ...m,
                        role: i === selected ? 'target' : m.role === 'target' ? 'display' : m.role,
                      })),
                    )
                  }
                >
                  {item.role === 'target' ? '当前修改件' : '设为修改件'}
                </button>
                <strong>只读参照</strong>
                {models.map(
                  (m, i) =>
                    m.role !== 'target' && (
                      <label key={i}>
                        <input
                          type="checkbox"
                          checked={m.role === 'reference'}
                          onChange={(e) =>
                            patch(i, { role: e.target.checked ? 'reference' : 'display' })
                          }
                        />
                        {instanceName(m)}
                      </label>
                    ),
                )}
                <small>不勾选的零件仅用于整机显示。总装参照按原文件只读。</small>
                <label>
                  工作名称
                  <input
                    maxLength={100}
                    value={title}
                    placeholder={'设计 · ' + instanceName(target!)}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label>
                  修改要求
                  <textarea
                    rows={4}
                    maxLength={2000}
                    value={goal}
                    placeholder="在右侧会话发送前可继续补充"
                    onChange={(e) => setGoal(e.target.value)}
                  />
                </label>
              </>
            )}
          </aside>
        )}
      </section>
      <footer>
        {step > 0 && (
          <button
            disabled={busy}
            onClick={() => {
              setStep(step - 1)
              setAnchor(null)
              setAlign(false)
              setError('')
            }}
          >
            上一步
          </button>
        )}
        <span role="status">
          {error ||
            (busy
              ? '正在处理 STEP…'
              : step === 2
                ? '只修改 ' + instanceName(target!) + ' 副本'
                : step === 1
                  ? '请核对位置与朝向，尚未检查干涉'
                  : '已选 ' + paths.length + ' 个文件')}
        </span>
        <button
          className="primary"
          disabled={busy || align || !paths.length || paths.length > 32}
          onClick={() => {
            if (!step) void preview()
            else if (step === 1) {
              setStep(2)
              explode(false)
              setIsolate(false)
              setError('')
            } else void start()
          }}
        >
          {['预览整机', '下一步 · 选择修改件', '开始工作'][step]}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
const noHidden: number[] = []

export function ProductAssembly({
  root,
  documents,
}: {
  root: string
  documents: {
    read(input: { path: string }): Promise<TaskResult<{ document: DesignDocument | null }>>
    onChanged(callback: (root: string) => void): () => void
  }
}) {
  const path = useTabStore((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTabId)
    return tab?.type === 'work-task' ? tab.filePath : undefined
  })
  const [bound, setBound] = useState<{ path: string; doc: DesignDocument }>()
  const [setup, setSetup] = useState<{ initial?: AssemblyInstance[] }>()
  useEffect(() => {
    if (!path) return
    let ticket = 0
    const load = async () => {
      const id = ++ticket
      const result = await documents.read({ path })
      if (id !== ticket) return
      const doc = result.success ? result.data.document : null
      setBound(doc?.properties.mode === 'part-edit' ? { path, doc } : undefined)
    }
    void load()
    const off = documents.onChanged((changed) => {
      if (root === changed) void load()
    })
    return () => {
      ticket++
      off()
    }
  }, [root, path, documents])
  const doc = bound && bound.path === path ? bound.doc : null
  const items = doc?.properties.assembly
  const scope = useAssemblyView(path ?? '', items?.findIndex((i) => i.role === 'target') ?? -1)
  const latest = doc && savedSteps(doc.records).at(-1)
  const next = () => {
    const dir = doc?.properties.resources.find((i) => i.access === 'write')?.path
    const initial = items?.map(
      (i): AssemblyInstance =>
        latest && dir && i.role === 'target'
          ? {
              ...i,
              adopted: { name: instanceName(i), version: Number(latest.file.slice(1, -5)) },
              path: dir + '/' + latest.file,
              solid: 0,
              hash: latest.hash,
              rotation: [0, 0, 0],
              offset: [0, 0, 0],
            }
          : i,
    )
    setSetup({ initial })
  }
  return (
    <div className="assembly-sidebar">
      {setup && (
        <ProductSetup root={root} initial={setup.initial} close={() => setSetup(undefined)} />
      )}
      {items && (
        <>
          <strong>
            {doc?.properties.title} · {items.length} 件
          </strong>
          <div className="assembly-tools">
            <button
              aria-pressed={!scope.isolate && !scope.exploded}
              onClick={() => scope.update({ hidden: [], isolate: false, exploded: false })}
            >
              装配
            </button>
            <button
              aria-pressed={scope.exploded}
              onClick={() => scope.update({ exploded: !scope.exploded, isolate: false })}
            >
              分解
            </button>
            <button
              aria-pressed={scope.isolate}
              onClick={() => scope.update({ isolate: !scope.isolate, exploded: false })}
            >
              隔离
            </button>
          </div>
          {items.map((m, i) => {
            const hidden = scope.hidden.includes(i)
            return (
              <div key={i} className="assembly-row">
                <button
                  aria-pressed={i === scope.selected}
                  title={m.path}
                  onClick={() =>
                    scope.update({ selected: i, hidden: scope.hidden.filter((n) => n !== i) })
                  }
                >
                  {instanceName(m)}
                  <small>{roles[m.role]}</small>
                </button>
                <button
                  aria-label={(hidden ? '显示' : '隐藏') + instanceName(m)}
                  disabled={scope.isolate || (!hidden && scope.hidden.length === items.length - 1)}
                  onClick={() =>
                    scope.update({
                      selected:
                        !hidden && scope.selected === i
                          ? items.findIndex((_, idx) => idx !== i && !scope.hidden.includes(idx))
                          : scope.selected,
                      hidden: hidden ? scope.hidden.filter((n) => n !== i) : [...scope.hidden, i],
                    })
                  }
                >
                  {hidden ? '显示' : '隐藏'}
                </button>
              </div>
            )
          })}
          <button onClick={next}>沿用{latest ? latest.file : '原装配'}新建工作</button>
        </>
      )}
      <button className="sidebar-primary-button" onClick={() => setSetup({})}>
        从项目文件选择 STEP
      </button>
      <button
        onClick={() => openNewWorkTaskForm([], 'part-edit', { lockMode: true, label: '结构设计' })}
      >
        使用已有零件目录（高级）
      </button>
    </div>
  )
}
