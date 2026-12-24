import { useMemo } from 'react'
import { MonthCalendar } from '../workspace-open/DiaryCalendar'
import { IconProjects } from '../../components/common/Icons'
import { useHub } from './hub-context'
import { journalOutline, revealJournalLine, useJournalText } from './journal-document'

/** The project document's sidebar: the shared month calendar and the text's own headings. */
export function JournalSidebar() {
  const { panorama: p, mode, go } = useHub()
  const text = useJournalText(p.view, p.selected)
  const headings = useMemo(() => journalOutline(text), [text])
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
            selected={p.selected}
            today={p.view.today}
            days={Object.fromEntries(p.view.dates.map((date) => [date, true]))}
            label="项目"
            entry="记录"
            unit="天有记录"
            open={(date) => {
              go('journal')
              p.setPanel('doc')
              void p.select(date)
            }}
          />
        )}
        <nav className="pj-outline" aria-label="正文大纲">
          {headings.map((heading, index) => (
            <button
              type="button"
              key={index}
              title={heading.title}
              style={{ paddingInlineStart: 14 + (heading.level - 1) * 12 }}
              onClick={() => {
                go('journal')
                p.setPanel('doc')
                revealJournalLine(text, heading.line)
              }}
            >
              <span>{heading.title}</span>
            </button>
          ))}
          {p.view && !headings.length && <small>正文暂无标题</small>}
        </nav>
      </div>
    </div>
  )
}
