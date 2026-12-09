import { SearchQuery, closeSearchPanel, getSearchQuery, setSearchQuery } from '@codemirror/search'
import { EditorView, type Panel } from '@codemirror/view'
import { EditorSelection } from '@codemirror/state'

export function sourceSearchPanel(view: EditorView): Panel {
  const dom = document.createElement('div')
  dom.className = 'cm-search markdown-find-bar'
  dom.setAttribute('role', 'search')
  dom.setAttribute('aria-label', '在源码中查找')
  const input = document.createElement('input')
  input.setAttribute('main-field', 'true')
  input.setAttribute('aria-label', '查找源码文本')
  input.placeholder = '查找'
  input.spellcheck = false
  const count = document.createElement('span')
  count.className = 'markdown-find-count'
  count.setAttribute('role', 'status')
  let matches: Array<{ from: number; to: number }> = []
  let current = -1

  function reveal(index: number) {
    const match = matches[index]
    if (!match) return
    view.dispatch({
      selection: EditorSelection.range(match.from, match.to),
      effects: EditorView.scrollIntoView(match.from),
    })
    input.focus()
  }
  function move(direction: number) {
    if (matches.length) reveal((current + direction + matches.length) % matches.length)
  }
  function button(label: string, text: string, click: () => void) {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('aria-label', label)
    button.textContent = text
    button.onclick = click
    return button
  }
  const previous = button('上一个匹配项', '↑', () => move(-1))
  const next = button('下一个匹配项', '↓', () => move(1))
  dom.append(
    input,
    count,
    previous,
    next,
    button('关闭查找', '×', () => closeSearchPanel(view)),
  )
  function refresh(queryChanged: boolean) {
    const { state } = view
    const query = getSearchQuery(state)
    if (queryChanged) {
      input.value = query.search
      matches = []
      if (query.valid) {
        const cursor = query.getCursor(state)
        for (let hit = cursor.next(); !hit.done; hit = cursor.next()) matches.push(hit.value)
      }
    }
    current = matches.findIndex(
      (m) => m.from === state.selection.main.from && m.to === state.selection.main.to,
    )
    count.textContent =
      query.search && !matches.length ? '无结果' : current + 1 + '/' + matches.length
    previous.disabled = next.disabled = !matches.length
  }
  input.oninput = () => {
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: input.value, literal: true })),
    })
    reveal(0)
  }
  input.onkeydown = (event) => {
    if (event.isComposing) return
    if (event.key === 'Enter') move(event.shiftKey ? -1 : 1)
    else if (event.key === 'Escape') closeSearchPanel(view)
    else return
    event.preventDefault()
  }
  refresh(true)
  return {
    dom,
    top: true,
    update(change) {
      const changed =
        change.docChanged ||
        change.transactions.some((tr) => tr.effects.some((effect) => effect.is(setSearchQuery)))
      if (changed || change.selectionSet) refresh(changed)
    },
  }
}
