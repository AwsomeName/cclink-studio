import { useEffect, useRef, useState } from 'react'
import type { KicadDocumentSnapshot } from '@shared/ipc/eda'
import { jlcNumber, type JlcCheck, type JlcPart } from '@shared/kicad-preview'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { DirectorySession } from '../agent-conversations/directory-capability'
import { openHttpUrlInNewBrowserTab } from '../browser/browser-link-navigation'
import { checkBoard } from '../hardware/check-board'
import type { useKicadDocument } from './use-kicad-document'
import { openCircuitFile, patchCircuitTab } from './circuit-navigation'
import { boardStem, groupParts, type CircuitPanel } from './circuit-model'
import './circuit.css'

export function CircuitSession({ tabId, file }: { tabId: string; file?: string }) {
  const tab = useTabStore((s) =>
    s.activeTabId === tabId ? s.tabs.find((t) => t.id === tabId) : undefined,
  )
  useEffect(() => {
    if (tab && file && tab.circuitRoot !== file) patchCircuitTab(tabId, { circuitRoot: file })
  }, [tab, tabId, file])
  if (!file || tab?.workspaceRef?.kind !== 'local' || !file.startsWith(tab.workspaceRef.path + '/'))
    return null
  return (
    <DirectorySession
      tab={tab}
      root={tab.workspaceRef.path}
      dir={boardStem(file).normalize('NFC')}
    />
  )
}
const message = (error: unknown) => String(error).replace(/^.*Error: /, '')
const size = (part: JlcPart) => part.footprint.replace(/^[^:]+:/, '') || '尺寸未填'
const marks = (parts: JlcPart[]) => parts.map((p) => p.ref).join('、')
const direction =
  '贴片方向未自动校正。请在嘉立创下单页核对正反面、位置和方向，尤其是芯片第一脚、二极管正负极。'
function AssemblyNotices({ report }: { report: JlcCheck }) {
  return (
    <>
      {!!report.excluded.length && (
        <p className="circuit-warn">
          未列入贴片的元件 · {report.excluded.length} 个
          <br />
          {report.excluded.join('、')}。请核对这些标记，确认没有漏掉需要安装的元件。
        </p>
      )}
      {report.placementWarnings.map((warning) => (
        <p className="circuit-warn" key={warning}>
          {warning}
        </p>
      ))}
    </>
  )
}
function PendingParts({ board, report, done }: { board: string; report: JlcCheck; done: boolean }) {
  const groups = groupParts(report.missing)
  const warning = report.unspecified.length > 0 && (
    <p role="alert">{report.unspecified.join('、')} 规格未填，平台可能无法匹配。</p>
  )
  if (!groups.length)
    return (
      <>
        <p>编号齐全，请再核对元件型号。</p>
        {warning}
      </>
    )
  return (
    <>
      <p className="circuit-warn">
        还有 {report.missing.length} 个元件没编号，需要你在嘉立创下单页逐个选型。清单编号留空。
        {!done && '可以直接生成。'}
      </p>
      {warning}
      <details open>
        <summary>
          待选分组名单（共 {groups.length} 组 · {report.missing.length} 个）
        </summary>
        {groups.map((group) => {
          const first = group[0],
            eligible = group.filter((p) => !p.reason)
          const sheet = board.slice(0, board.lastIndexOf('/') + 1) + first.sheet
          return (
            <article key={first.ref}>
              <strong>
                {first.value || '规格未填'} · {size(first)} · 共 {group.length} 个
              </strong>
              {first.spec && <p>{first.spec}</p>}
              <p>
                {first.sheet} · {marks(group)}
              </p>
              {!done &&
                group
                  .filter((p) => p.reason)
                  .map((p) => (
                    <p key={p.ref}>
                      {p.ref} · {p.reason}
                    </p>
                  ))}
              {!done && eligible.length > 0 && (
                <button
                  className="primary"
                  onClick={() =>
                    openCircuitFile(sheet, {
                      kind: 'fill',
                      board,
                      version: report.version,
                      parts: eligible,
                    })
                  }
                >
                  补编号
                </button>
              )}
            </article>
          )
        })}
      </details>
    </>
  )
}
export function ExportPanel({
  tabId,
  board,
  panel,
  dirty,
}: {
  tabId: string
  board: string
  panel: Extract<CircuitPanel, { kind: 'export' }>
  dirty: boolean
}) {
  const [check, setCheck] = useState<JlcCheck>(),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0)
  const root = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const { mode, result, busy } = panel
  const jlc = mode === 'jlc'
  const pending = useTabStore((s) =>
    s.tabs.some((t) => t.dirty && t.filePath === boardStem(board) + '.kicad_sch'),
  )
  const blocked = dirty || (jlc && pending)
  // Revalidate a prior export on tab return, without rerunning KiCad on a fresh result.
  const previous = useRef(result)
  useEffect(() => {
    if (!result?.jlc) return
    let live = true
    const reset = () => {
      if (live) patchCircuitTab(tabId, { circuit: { kind: 'export', mode: 'jlc' } })
    }
    if (blocked) {
      reset()
      return
    }
    if (result !== previous.current) return
    void window.cclinkStudio.fs
      .inspectKicadAssembly(board)
      .then((data) => {
        if (data.version !== result.jlc?.version) reset()
      })
      .catch(reset)
    return () => {
      live = false
    }
  }, [result, tabId, board, blocked])
  const update = (next?: typeof panel) => patchCircuitTab(tabId, { circuit: next })
  useEffect(() => {
    let live = true
    setCheck(undefined)
    setError('')
    if (jlc && !result && !blocked)
      window.cclinkStudio.fs
        .inspectKicadAssembly(board)
        .then((data) => {
          if (live) setCheck(data)
        })
        .catch((e) => {
          if (live) setError(message(e))
        })
    return () => {
      live = false
    }
  }, [board, jlc, blocked, result, retry])
  async function generate() {
    if (busy || blocked || (jlc && (!check || check.errors.length))) return
    update({ kind: 'export', mode, busy: true })
    try {
      const result =
        jlc && check
          ? await window.cclinkStudio.fs.exportKicadManufacturing(board, check.version)
          : await window.cclinkStudio.fs.exportKicadManufacturing(board)
      update({ kind: 'export', mode, result })
    } catch (e) {
      update({ kind: 'export', mode, error: message(e) })
    }
  }
  const refresh = () => {
    update({ kind: 'export', mode })
    setRetry((n) => n + 1)
  }
  const report = result?.jlc ?? check
  return (
    <aside className="circuit circuit-panel">
      <header>
        <strong>{result ? '导出完成' : '导出生产文件'}</strong>
        <button aria-label="关闭导出" disabled={busy} onClick={() => update()}>
          ×
        </button>
      </header>
      <div className="circuit-scroll" key={result?.folder ?? mode}>
        {result ? (
          <>
            <strong>已保存在本机</strong>
            <p>{result.folder}</p>
            <p>
              板子检查 · {result.drc.errors} 个错误 · {result.drc.unconnected} 处未连接 ·{' '}
              {result.drc.warnings} 个警告
            </p>
            {result.jlc ? (
              <>
                <AssemblyNotices report={result.jlc} />
                <strong>下一步 · 自己到嘉立创下单页</strong>
                <ol>
                  <li>
                    上传做板压缩包
                    <br />
                    {result.zipPath.split('/').pop()}
                  </li>
                  <li>
                    选贴片，上传买哪些元件的清单
                    <br />
                    {result.bomPath?.split('/').pop()}
                  </li>
                  <li>
                    上传元件装在哪里的坐标表
                    <br />
                    {result.positionsPath.split('/').pop()}
                  </li>
                </ol>
                <PendingParts board={board} report={result.jlc} done />
              </>
            ) : (
              result.files.map((f) => <p key={f.name}>{f.name}</p>)
            )}
          </>
        ) : (
          <>
            <p>导出方式 · 仅生成本地文件</p>
            <div className="circuit-pair">
              {(['regular', 'jlc'] as const).map((m) => (
                <button
                  key={m}
                  disabled={busy}
                  aria-pressed={mode === m}
                  onClick={() => update({ kind: 'export', mode: m })}
                >
                  {m === 'regular' ? '常规导出' : '嘉立创贴片'}
                </button>
              ))}
            </div>
            {!jlc && (
              <p>
                生成通用生产文件，包括做板压缩包、坐标和检查报告。有同名原理图时也会生成元件清单。
              </p>
            )}
            {blocked ? (
              <p role="alert">请先保存图纸和板子，再准备下单文件。</p>
            ) : (
              jlc &&
              (!check && !error ? (
                <p>正在检查板子，核对清单和坐标…</p>
              ) : (
                check && (
                  <>
                    <AssemblyNotices report={check} />
                    {check.errors.length ? (
                      <>
                        <p role="alert">先处理以下问题，仍可常规导出。</p>
                        {check.errors.map((e, i) => (
                          <p key={i}>{e}</p>
                        ))}
                        <button onClick={() => openCircuitFile(boardStem(board) + '.kicad_sch')}>
                          查看原理图
                        </button>
                      </>
                    ) : (
                      <PendingParts board={board} report={check} done={false} />
                    )}
                    {!!check.warnings && <p>板子检查有 {check.warnings} 个警告，请核对。</p>}
                  </>
                )
              ))
            )}
            {(error || panel.error) && <p role="alert">{error || panel.error}</p>}
            {jlc && !busy && (error || check || panel.error) && (
              <button onClick={refresh}>重新检查</button>
            )}
          </>
        )}
      </div>
      <footer>
        {jlc && <div className="circuit-warn">{direction}</div>}
        {result ? (
          <>
            <button onClick={() => window.cclinkStudio.fs.openPath(result.folder)}>
              打开本机文件夹
            </button>
            {root.kind === 'local' && (
              <button className="primary" onClick={() => checkBoard(root.path, result.folder)}>
                去硬件生产检查
              </button>
            )}
            <button onClick={refresh}>重新准备</button>
          </>
        ) : (
          <>
            {jlc && report && !report.errors.length && (
              <span>待选型 · {report.missing.length} 个（清单编号留空）</span>
            )}
            <button
              className="primary"
              disabled={busy || blocked || (jlc && (!check || !!check.errors.length))}
              onClick={generate}
            >
              {busy ? '正在生成…' : '生成文件'}
            </button>
          </>
        )}
      </footer>
    </aside>
  )
}

export function FillPanel({
  tabId,
  panel,
  doc,
  snapshot,
  root,
}: {
  tabId: string
  panel: Extract<CircuitPanel, { kind: 'fill' }>
  doc: ReturnType<typeof useKicadDocument>
  snapshot: KicadDocumentSnapshot
  root?: string
}) {
  const { parts, board, version } = panel
  const [selected, setSelected] = useState(() =>
    panel.chosen ? parts.filter((p) => panel.chosen!.includes(p.ref)) : parts,
  )
  const [number, setNumber] = useState(panel.number ?? ''),
    [error, setError] = useState(''),
    [working, setWorking] = useState(false)
  const applied = panel.applied
  const [verified, setVerified] = useState(false),
    [saved, setSaved] = useState(false)
  const first = parts[0]
  const locked = working || saved || snapshot.dirty || doc.saving
  const ready = applied === snapshot.revision && snapshot.dirty
  async function apply() {
    if (locked || !selected.length || selected.length > 200 || !jlcNumber.test(number)) return
    setWorking(true)
    setError('')
    try {
      const check = await window.cclinkStudio.fs.inspectKicadAssembly(board)
      const disk = await window.cclinkStudio.fs.readTextDocument(snapshot.path)
      if (
        useTabStore.getState().activeTabId !== tabId ||
        disk.content !== snapshot.text ||
        snapshot.externalChange ||
        snapshot.review ||
        check.version !== version ||
        check.errors.length ||
        root !== boardStem(board) + '.kicad_sch' ||
        selected.some(
          (p) =>
            !check.missing.some(
              (m) =>
                !m.reason &&
                m.ref === p.ref &&
                m.uuid === p.uuid &&
                m.field === p.field &&
                m.sheet === p.sheet &&
                board.slice(0, board.lastIndexOf('/') + 1) + m.sheet === snapshot.path,
            ),
        )
      )
        throw Error('图纸或元件已变化，或不能唯一定位。请回到板子重新检查。')
      await doc.edit(
        selected.map((p) => ({ op: 'set_field', uuid: p.uuid, field: p.field, value: number })),
        (revision) =>
          patchCircuitTab(tabId, {
            circuit: { ...panel, applied: revision, chosen: selected.map((p) => p.ref), number },
          }),
      )
    } catch (e) {
      setError(message(e))
    } finally {
      setWorking(false)
    }
  }
  async function save() {
    if (!ready || working) return
    setWorking(true)
    try {
      if (await doc.save()) {
        setSaved(true)
        setNumber('')
        const result = await window.cclinkStudio.fs.inspectKicadAssembly(board)
        if (
          result.errors.length ||
          selected.some(
            (p) => !result.assigned.some((item) => item.ref === p.ref && item.number === number),
          )
        )
          throw Error('已保存，核对未通过，请回到板子重新检查')
        setVerified(true)
        patchCircuitTab(tabId, {
          circuit: { ...panel, number: undefined, applied: undefined, chosen: [] },
        })
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setWorking(false)
    }
  }
  const back = () => {
    patchCircuitTab(tabId, { circuit: undefined })
    void openCircuitFile(board, { kind: 'export', mode: 'jlc' })
  }
  return (
    <aside className="circuit circuit-panel" onKeyDown={(e) => e.stopPropagation()}>
      <header>
        <strong>同组补编号 · {first.value || '规格未填'}</strong>
        <span>{size(first)}</span>
      </header>
      <div className="circuit-scroll">
        {first.spec && <p>{first.spec}</p>}
        <p>
          {first.sheet} · 共 {parts.length} 个（{marks(parts)}）
        </p>
        {saved ? (
          <p>
            {verified ? '写回后已核对' : '已保存'} {marks(selected)}。
            {selected.length < parts.length &&
              '未修改 ' + marks(parts.filter((p) => !selected.includes(p)))}
          </p>
        ) : (
          <>
            <label>
              立创编号
              <input
                aria-label="立创编号"
                placeholder="大写 C 加数字"
                disabled={locked}
                value={number}
                onChange={(e) => setNumber(e.target.value)}
              />
            </label>
            {number && !jlcNumber.test(number) && <p role="alert">编号只能是大写 C 加数字。</p>}
            <p>先核对规格、精度、功率和外形尺寸。应用后可以一起撤销，保存才会写回原理图。</p>
            <button
              onClick={() =>
                openHttpUrlInNewBrowserTab({
                  url: 'https://www.szlcsc.com/',
                  title: '立创商城',
                  sourceTabId: tabId,
                })
              }
            >
              去立创商城查找
            </button>
            <div className="circuit-pair">
              <button disabled={locked} onClick={() => setSelected(parts)}>
                全选
              </button>
              <button disabled={locked} onClick={() => setSelected([])}>
                清空
              </button>
            </div>
            <p>
              将写入哪些元件（已选 {selected.length} / {parts.length}）
            </p>
            {parts.map((p) => (
              <label className="circuit-part" key={p.uuid}>
                <input
                  type="checkbox"
                  checked={selected.includes(p)}
                  disabled={locked}
                  onChange={(e) => {
                    const add = e.target.checked
                    setSelected(
                      parts.filter((part) => (part === p ? add : selected.includes(part))),
                    )
                  }}
                />
                {p.ref} · {p.field}
              </label>
            ))}
            <p>
              {ready ? '已应用，尚未保存' : '本次范围'} · {marks(selected) || '未选择'}
            </p>
            {selected.length > 200 && (
              <p role="alert">一次最多补 200 个，请去掉部分勾选，保存后再补余下的。</p>
            )}
            {snapshot.dirty && !ready && <p role="alert">图纸另有修改，请先在编辑器保存或撤销。</p>}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer>
        {!saved && (
          <>
            {ready ? (
              <button disabled={working} onClick={() => doc.undo()}>
                撤销本次补编号
              </button>
            ) : (
              <button
                className="primary"
                disabled={
                  locked || !selected.length || selected.length > 200 || !jlcNumber.test(number)
                }
                onClick={apply}
              >
                {working ? '正在核对…' : '应用到所选 ' + selected.length + ' 个'}
              </button>
            )}
            <button
              className={ready ? 'primary' : ''}
              disabled={working || !ready || doc.saving}
              onClick={save}
            >
              保存写回原理图
            </button>
          </>
        )}
        <button disabled={working} onClick={back}>
          返回电路板
        </button>
      </footer>
    </aside>
  )
}
