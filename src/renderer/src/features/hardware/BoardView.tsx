import { useCallback, useEffect } from 'react'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useHardwareStore } from '../../stores/hardware-store'
import { DirectorySession, updateDirectoryTab } from '../agent-conversations/directory-capability'
import { BoardCheckResults, BoardTop, useBoardCheck } from './BoardCheck'
import { checkBoard } from './BoardSidebar'

function tokens(text: string, known: Set<string>, jump: (ref: string) => void) {
  return text.split(/([\w.-]+)/).map((v, i) =>
    known.has(v) ? (
      <button key={i} onClick={() => jump(v)}>
        {v}
      </button>
    ) : (
      v
    ),
  )
}
type View = NonNullable<Tab['boardView']>
export function BoardView({ tab, root, dir }: { tab: Tab; root: string; dir: string }) {
  const patch = useCallback(
    (value: Partial<View>) => {
      const current = useTabStore.getState().tabs.find((t) => t.id === tab.id)
      if (current) updateDirectoryTab(tab.id, { boardView: { ...current.boardView, ...value } })
    },
    [tab.id],
  )
  const save = useCallback((zoom: View['zoom']) => patch({ zoom }), [patch])
  const check = useBoardCheck(dir, tab.boardView?.selected ?? null, (selected) =>
    patch({ selected }),
  )
  const written = useHardwareStore((s) => (s.workspacePath === dir ? s.report : null))
  const error = useHardwareStore((s) => (s.workspacePath === dir ? s.error : null))
  const busy = useHardwareStore((s) => s.workspacePath === dir && s.savingReport)
  useEffect(() => {
    if (written) check.reload()
  }, [written])
  const section = tab.boardView?.section ?? '板图与检查'
  const show = (section: string) => patch({ section })
  const jump = (ref: string) => {
    check.select(ref, true)
    show('板图与检查')
  }
  const table = section === 'BOM 表' ? check.report?.bom : check.report?.centroid
  const issue =
    error ||
    check.error ||
    check.report?.risks.find((r) => /无法读取|解析失败/.test(r.title))?.detail
  const refs = check.known
  return (
    <div className="board-workspace">
      <DirectorySession tab={tab} root={root} dir={dir} />
      <nav>
        {['板图与检查', '检查报告.md', 'BOM 表', '坐标表'].map((name) => (
          <button key={name} aria-pressed={section === name} onClick={() => show(name)}>
            {name}
          </button>
        ))}
      </nav>
      {busy ? (
        <p>正在检查生产资料…</p>
      ) : issue ? (
        <aside role="alert">
          {issue}{' '}
          <button
            onClick={() => {
              check.reload()
              checkBoard(root, dir)
            }}
          >
            重试检查
          </button>
        </aside>
      ) : null}
      {section === '板图与检查' ? (
        <>
          <div className="board-drawing">
            <BoardTop check={check} view={tab.boardView?.zoom} save={save} />
          </div>
          <div className="board-scroll">
            {check.selected && (
              <div>
                <button onClick={() => show('检查报告.md')}>回报告</button>
                <button onClick={() => show('BOM 表')}>查看 BOM 行</button>
                <button onClick={() => show('坐标表')}>查看坐标表</button>
              </div>
            )}
            <BoardCheckResults check={check} />
          </div>
        </>
      ) : section === '检查报告.md' ? (
        <article className="board-scroll">
          {check.text ? (
            <>
              <small>自动结果区由检查更新，手工备注请写在区外。</small>
              {check.text.split(/\r?\n/).map((line, i) => {
                if (/^<!-- cclink:production:(start|end) -->$/.test(line)) return null
                const content = tokens(line.replace(/^#+ /, ''), refs, jump)
                return line.startsWith('#') ? (
                  <h3 key={i}>{content}</h3>
                ) : (
                  <div key={i}>{content}</div>
                )
              })}
            </>
          ) : (
            <p>还没有报告，请从左侧检查生产资料。</p>
          )}
        </article>
      ) : (
        <div className="board-scroll">
          {!table || table.unsupported ? (
            <p>{table?.warning || '缺少' + section + '，请补齐资料后重新检查。'}</p>
          ) : (
            <>
              {check.selected && !table.referenceDesignators.includes(check.selected) && (
                <p>
                  {section}里没有位号 {check.selected}
                </p>
              )}
              <table>
                <thead>
                  <tr>
                    {Object.keys(table.rows[0] ?? {}).map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, i) => (
                    <tr
                      key={i}
                      className={
                        check.selected &&
                        Object.values(row).some((v) =>
                          v.split(/[\s,;，、]+/).includes(check.selected!),
                        )
                          ? 'current'
                          : ''
                      }
                      ref={(el) => {
                        if (el?.className) el.scrollIntoView({ block: 'nearest' })
                      }}
                    >
                      {Object.entries(row).map(([k, v]) => (
                        <td key={k}>{tokens(v, refs, jump)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  )
}
