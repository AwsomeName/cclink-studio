import { IconChevronDown } from '../../components/common/Icons'
import { sites, siteIds, sourceCategories, sources, type SiteId, type Source } from './search-model'

export function SourceBar({
  selected,
  site,
  open,
  busy,
  setOpen,
  toggle,
  clear,
  visit,
}: {
  selected: Source[]
  site?: SiteId
  open: boolean
  busy: boolean
  setOpen: (open: boolean) => void
  toggle: (source: Source) => void
  clear: () => void
  visit: (site: SiteId) => void
}) {
  return (
    <div className="gs-bar">
      <div data-gs-menu>
        <button
          type="button"
          className="gs-source-button"
          aria-expanded={open}
          aria-controls="gs-sources"
          onClick={() => setOpen(!open)}
        >
          搜索来源 <b>{selected.length}</b>
          <IconChevronDown size={11} />
        </button>
        {open && (
          <div className="gs-popover gs-sources" id="gs-sources" role="group" aria-label="搜索来源">
            {sourceCategories.map((category) => (
              <fieldset key={category.label}>
                <legend>{category.label}</legend>
                {category.items.map((id) => (
                  <label key={id} data-checked={selected.includes(id)}>
                    <input
                      type="checkbox"
                      checked={selected.includes(id)}
                      onChange={() => toggle(id)}
                    />
                    {id === 'settings' ? '设置' : sources[id]}
                  </label>
                ))}
              </fieldset>
            ))}
            <div className="gs-sources-foot">
              <span>已选 {selected.length} 项 · 联网源按回车提交</span>
              <button type="button" disabled={!selected.length} onClick={clear}>
                清空
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="gs-sites" role="group" aria-label="在新标签页打开网站">
        <span>
          <span aria-hidden="true">↗</span>
          新标签
        </span>
        {siteIds.map((id) => (
          <button
            type="button"
            key={id}
            title={'@' + id + ' + 空格'}
            aria-pressed={site === id}
            disabled={busy}
            onClick={() => visit(id)}
          >
            {sites[id]}
          </button>
        ))}
      </div>
    </div>
  )
}
