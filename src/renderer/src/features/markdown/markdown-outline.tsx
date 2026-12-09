import { useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'

export function outlineHeadings(doc: Node) {
  const headings: Array<{ pos: number; level: number; title: string }> = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading')
      headings.push({ pos, level: node.attrs.level, title: node.textContent })
    return !node.isTextblock
  })
  return headings
}

export function MarkdownOutline({
  editor,
  container,
  doc,
}: {
  editor: Editor
  container: HTMLElement
  doc: Node
}) {
  const entries = useMemo(() => outlineHeadings(doc), [doc])
  const positions = useRef(entries)
  positions.current = entries
  // Text edits move later ProseMirror positions without changing the outline itself.
  const previous = useRef(entries)
  if (
    previous.current.length !== entries.length ||
    entries.some(
      (h, i) => h.title !== previous.current[i].title || h.level !== previous.current[i].level,
    )
  )
    previous.current = entries
  const headings = previous.current
  const [active, setActive] = useState(-1)
  useEffect(() => {
    let frame: number | undefined
    function measure() {
      frame = undefined
      const top = container.getBoundingClientRect().top + 5
      if (
        container.scrollTop > 0 &&
        container.scrollTop + container.clientHeight >= container.scrollHeight - 1
      ) {
        setActive(headings.length - 1)
        return
      }
      let current = positions.current[0]?.pos === 0 ? 0 : -1
      for (const [index, { pos }] of positions.current.entries()) {
        const heading = editor.view.nodeDOM(pos)
        if (!(heading instanceof HTMLElement)) continue
        if (heading.getBoundingClientRect().top > top) break
        current = index
      }
      setActive(current)
    }
    function schedule() {
      if (frame === undefined) frame = requestAnimationFrame(measure)
    }
    schedule()
    editor.on('update', schedule)
    container.addEventListener('scroll', schedule)
    const resize = new ResizeObserver(schedule)
    resize.observe(editor.view.dom)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      editor.off('update', schedule)
      container.removeEventListener('scroll', schedule)
      resize.disconnect()
    }
  }, [editor, headings, container])
  return (
    <nav className="markdown-outline" aria-label="文档大纲">
      {headings.length === 0 && <span>暂无标题</span>}
      {headings.map(({ level, title }, index) => (
        <button
          type="button"
          key={index}
          aria-current={active === index ? 'location' : undefined}
          style={{ paddingInlineStart: 8 + (level - 1) * 12 }}
          onClick={() => {
            const heading = editor.view.nodeDOM(positions.current[index].pos)
            if (heading instanceof HTMLElement) {
              container.scrollTop +=
                heading.getBoundingClientRect().top - container.getBoundingClientRect().top
              setActive(index)
            }
          }}
        >
          {title || '无标题'}
        </button>
      ))}
    </nav>
  )
}
