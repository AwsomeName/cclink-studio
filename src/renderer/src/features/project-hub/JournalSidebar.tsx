import { useMemo } from 'react'
import { MonthCalendar } from '../workspace-open/DiaryCalendar'
import { IconProjects } from '../../components/common/Icons'
import { useHub } from './hub-context'
import {
  journalOutline,
  revealJournalLine,
  useJournalRulesText,
  useJournalText,
} from './journal-document'

/** The project document's sidebar: the shared month calendar and the active document's headings. */
export function JournalSidebar() {
  const { panorama: p, mode, route, go } = useHub()
  const isRules = p.panel === 'rules' && Boolean(p.view?.rulesPath)
  const docText = useJournalText(p.view, p.selected)
  const rulesText = useJournalRulesText(p.view)
  const activeText = isRules ? rulesText : docText
  const headings = useMemo(() => journalOutline(activeText), [activeText])
  return (
    <div className="hub-nav" hidden={mode !== 'workspace-home'}>
      <header>
        <IconProjects />
        项目
      </header>
      <div className="hub-tree-body">
        {p.view && p.month && (
          <MonthCalendar
            month={p.month}
            setMonth={p.setMonth}
            selected={isRules ? '' : p.selected}
            today={p.view.today}
            days={Object.fromEntries(p.view.dates.map((date) => [date, true]))}
            label="项目"
            entry="记录"
            unit="天有记录"
            open={(date) => {
              void (async () => {
                if (date === p.selected) {
                  if (!(await p.setPanel('doc'))) return
                } else {
                  if (!(await p.select(date))) return
                  if (!(await p.setPanel('doc'))) return
                }
                if (route !== 'journal') go('journal')
              })()
            }}
          />
        )}
        <nav className="pj-outline" aria-label={isRules ? '规则大纲' : '正文大纲'}>
          {headings.map((heading, index) => (
            <button
              type="button"
              key={index}
              title={heading.title}
              style={{ paddingInlineStart: 14 + (heading.level - 1) * 12 }}
              onClick={() => {
                if (route !== 'journal') go('journal')
                if (!isRules) void p.setPanel('doc')
                revealJournalLine(activeText, heading.line)
              }}
            >
              <span>{heading.title}</span>
            </button>
          ))}
          {p.view && !headings.length && <small>{isRules ? '规则暂无标题' : '正文暂无标题'}</small>}
        </nav>
      </div>
    </div>
  )
}
