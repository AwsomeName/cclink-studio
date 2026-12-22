import { useState } from 'react'
import { renderHomeInline, type HomeLayout } from './home-layout'

export function HomeTabs({
  layout,
  active,
  select,
}: {
  layout: HomeLayout
  active?: string
  select: (key: string) => void
}) {
  return (
    <>
      {!!layout.pages.length && (
        <nav aria-label="项目详情" className="ph-nav">
          {layout.pages.map((p) => (
            <button key={p.key} aria-pressed={p.key === active} onClick={() => select(p.key)}>
              {p.label}
            </button>
          ))}
        </nav>
      )}
      {!!layout.warnings.length && (
        <p role="alert" className="amber">
          {layout.warnings.slice(0, 3).join(' · ')}
        </p>
      )}
    </>
  )
}

function Inline({ text }: { text: string }) {
  return <span dangerouslySetInnerHTML={{ __html: renderHomeInline(text) }} />
}

type Props = { open: (target: string) => void }
export function HomeBlocks({ blocks, open }: Props & { blocks: HomeLayout['intro'] }) {
  return (
    <div
      className="ph-stack ph-markdown"
      onClick={(e) => {
        const target = (e.target as Element)
          .closest('button[data-target]')
          ?.getAttribute('data-target')
        if (target) open(target)
      }}
    >
      {blocks.map(({ view, rows, items, html }, i) => {
        if (view === '卡片' && rows && rows.length > 1)
          return (
            <div className="ph-cards" key={i}>
              {rows.slice(1).map((cells, j) => (
                <dl className="ph-card" key={j}>
                  {cells.map((cell, k) => (
                    <div key={k}>
                      <dt>
                        <Inline text={rows[0][k]} />
                      </dt>
                      <dd>
                        <Inline text={cell} />
                      </dd>
                    </div>
                  ))}
                </dl>
              ))}
            </div>
          )
        if (view === '清单' && items) {
          const checked = items.filter(([flag]) => flag !== ' ').length
          return (
            <section key={i} className="ph-card">
              <div className="ph-line">
                <progress className="ph-grow" max={items.length} value={checked} />
                {checked} / {items.length} 已勾选
              </div>
              {items.map(([flag, title], j) => (
                <div key={j} className="ph-row">
                  {flag === ' ' ? (
                    <>
                      □ <Inline text={title} />
                    </>
                  ) : (
                    <s>
                      ✓ <Inline text={title} />
                    </s>
                  )}
                </div>
              ))}
            </section>
          )
        }
        if (view === '时间轴' && items)
          return (
            <div key={i} className="ph-card ph-timeline">
              {items.map(([when, title], j) => (
                <div key={j}>
                  <time>{when}</time>
                  <Inline text={title} />
                </div>
              ))}
            </div>
          )
        return <div key={i} className="ph-text" dangerouslySetInnerHTML={{ __html: html }} />
      })}
    </div>
  )
}
export function MarkdownHome({ layout, open }: Props & { layout: HomeLayout }) {
  const [key, select] = useState<string>()
  const page = layout.pages.find((p) => p.key === key) ?? layout.pages[0]
  return (
    <div className="ph2">
      <HomeBlocks blocks={layout.intro} open={open} />
      <HomeTabs layout={layout} active={page?.key} select={select} />
      {page?.blocks && <HomeBlocks blocks={page.blocks} open={open} />}
      {page && !page.blocks?.length && <small>此页签暂无内容</small>}
    </div>
  )
}
