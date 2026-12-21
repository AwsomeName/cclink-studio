import { useTerminalReason } from './project-tools'
import { useEffect, useRef, useState } from 'react'
import { studioHomeFile } from '@shared/studio-home'
import type { LocalWorkspaceRef, RemoteWorkspaceRef } from '@shared/workspace-ref'
import logo from '../../../../../resources/icon.png'
import { useCommandStore } from '../../stores/command-store'
import { useUIStore } from '../../stores/ui-store'
import { showWorkspaceHome } from './workspace-home-navigation'
import type { HomeDocument, HomeLink, HomeItem } from './studio-home-document'

type Props = {
  doc: HomeDocument
  name: string
  workspace: LocalWorkspaceRef | RemoteWorkspaceRef
  electronics: boolean
  open: (target: string) => void
  onLegacy: () => void
}

export function HomeContents({ doc, name, workspace, electronics, open, onLegacy }: Props) {
  const { stages } = doc
  const [choice, select] = useState<string>()
  const [notice, setNotice] = useState('')
  const track = useRef<HTMLOListElement>(null)
  const local = workspace.kind === 'local'
  const occurrences = new Map<string, number>()
  const keys = stages.map(({ name }) => {
    const count = occurrences.get(name) ?? 0
    occurrences.set(name, count + 1)
    return name + '\n' + count
  })
  const chosen = keys.indexOf(choice ?? '')
  const current = stages.findIndex((s) => s.current)
  const index = chosen >= 0 ? chosen : Math.max(0, current)
  const active = stages[index]
  useEffect(() => {
    const list = track.current
    const node = list?.children[index]
    if (!list || !(node instanceof HTMLElement)) return
    const center = () => {
      if (
        node.offsetLeft < list.scrollLeft ||
        node.offsetLeft + node.offsetWidth > list.scrollLeft + list.clientWidth
      )
        list.scrollLeft = node.offsetLeft + (node.offsetWidth - list.clientWidth) / 2
    }
    center()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(center)
    observer?.observe(list)
    return () => observer?.disconnect()
  }, [index, doc])
  function step(to: number, focus = false) {
    if (!keys[to]) return
    select(keys[to])
    if (focus) track.current?.querySelectorAll('button')[to]?.focus({ preventScroll: true })
  }
  function link({ target, label }: HomeLink, i: number) {
    return (
      <button key={i} className="sh-link" title={target} onClick={() => open(target)}>
        {label}
      </button>
    )
  }
  function item(row: HomeItem, i: number) {
    return (
      <li key={i}>
        {row.links.map(link)}
        {row.text && <span>{row.text}</span>}
        {row.command && (
          <button
            title="仅复制命令"
            onClick={() =>
              void navigator.clipboard.writeText(row.command!).then(
                () => setNotice('已复制命令，未执行'),
                () => setNotice('复制失败'),
              )
            }
          >
            <code>{row.command}</code> ⧉
          </button>
        )}
      </li>
    )
  }
  function group(title: string) {
    const rows = doc.groups.get(title)
    if (!rows?.length) return null
    return (
      <section>
        <h2>
          {title}
          {title === '项目待办' && <small>{rows.length}</small>}
        </h2>
        <ul>{rows.map(item)}</ul>
      </section>
    )
  }
  return (
    <>
      <header className="sh-bar">
        <img src={logo} width="44" height="44" alt="" />
        <div>
          <h1>{doc.title || name}</h1>
          <small title={workspace.path}>
            {name} · {studioHomeFile}
          </small>
        </div>
        <button onClick={() => open(studioHomeFile)}>{local ? '编辑原文' : '查看原文'}</button>
      </header>
      {doc.summary && <p className="sh-summary">{doc.summary}</p>}
      {doc.warnings.length > 0 && (
        <div role="alert" className="studio-home-alert">
          {doc.warnings.slice(0, 3).join('，')}。请查看原文。
        </div>
      )}
      {(doc.note || active) && (
        <section className="sh-plan">
          <div className="sh-bar">
            <h2>开发计划</h2>
            <small>{doc.note}</small>
            {active && (
              <div className="sh-controls">
                <button
                  disabled={index === 0}
                  aria-label="上一阶段"
                  onClick={() => step(index - 1)}
                >
                  ‹
                </button>
                {current >= 0 && <button onClick={() => step(current)}>当前阶段</button>}
                <button
                  disabled={index === stages.length - 1}
                  aria-label="下一阶段"
                  onClick={() => step(index + 1)}
                >
                  ›
                </button>
              </div>
            )}
          </div>
          {active && (
            <>
              <ol className="sh-stages" ref={track} aria-label="按预计完成日排列的阶段">
                {stages.map((s, i) => (
                  <li key={keys[i]}>
                    <button
                      aria-current={s.current ? 'step' : undefined}
                      aria-pressed={i === index}
                      onClick={() => step(i)}
                      onKeyDown={(e) => {
                        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                        e.preventDefault()
                        step(
                          e.key === 'Home'
                            ? 0
                            : e.key === 'End'
                              ? stages.length - 1
                              : i + (e.key === 'ArrowRight' ? 1 : -1),
                          true,
                        )
                      }}
                    >
                      <span className="sh-date">
                        {s.date ? s.date.replaceAll('-', '.') : '待排期'}
                      </span>
                      <span aria-hidden="true" className="sh-axis">
                        <i />
                      </span>
                      <strong>{s.name}</strong>
                      <span className="sh-tasks">
                        {s.work.map((text, j) => (
                          <span key={j}>{text}</span>
                        ))}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
              <div className="sh-detail" aria-live="polite">
                <div className="sh-bar">
                  <h2>{active.name}</h2>
                  {active.current && <small>当前阶段</small>}
                  <div>{active.links.map(link)}</div>
                </div>
                {active.acceptance && (
                  <p>
                    <small>验收方式</small>
                    {active.acceptance}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      )}
      <div className="sh-grid">
        {group('项目待办')}
        <aside>
          {group('常用资料')}
          {group('项目约定')}
        </aside>
      </div>
      {group('快捷入口')}
      <HomeActions workspace={workspace} electronics={electronics} onLegacy={onLegacy} />
      {notice && <p role="status">{notice}</p>}
    </>
  )
}

export function HomeActions({
  workspace,
  electronics,
  onLegacy,
}: Pick<Props, 'workspace' | 'electronics' | 'onLegacy'>) {
  const local = workspace.kind === 'local'
  const terminalReason = useTerminalReason()
  const [notice, setNotice] = useState('')
  const execute = (id: string) =>
    void useCommandStore
      .getState()
      .executeCommand(id, { source: 'toolbar' })
      .then((result) => setNotice(result.ok ? '' : result.message || '操作失败'))
  return (
    <>
      <footer>
        <button onClick={() => useUIStore.getState().showPanel('files')}>浏览文件</button>
        {local && electronics && (
          <button onClick={() => useUIStore.getState().showPanel('production')}>生产检查</button>
        )}
        <button onClick={() => execute('agent.newConversation')}>新建会话</button>
        {!terminalReason && <button onClick={() => execute('terminal.newTab')}>终端</button>}
        <button onClick={() => execute('workspace.progress')}>项目进度</button>
        <button onClick={onLegacy}>{local ? '项目记忆与原说明' : '原项目说明'}</button>
        <button onClick={() => showWorkspaceHome(workspace, 'user', 'workspace')}>项目设置</button>
      </footer>
      {notice && <p role="status">{notice}</p>}
    </>
  )
}
