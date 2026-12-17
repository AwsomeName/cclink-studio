// Runs in the guest only. The host makes all authorization decisions.
import {
  createRoot,
  createElement,
  Fragment,
  useLayoutEffect,
  initSpace,
  setRoute,
} from './vendor.js'
const call = async (name, body) => {
  const response = await fetch(
    '/' + name,
    body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) },
  )
  const result = await response.json()
  if (!response.ok) throw Error(result.error || '个人应用会话已结束')
  return result
}
const report = () => void call('failed').catch(() => {})
window.addEventListener('error', report)
window.addEventListener('unhandledrejection', report)
let dirty = false
function setDirty(value) {
  if (dirty === value) return
  dirty = value
  void call('dirty', dirty).catch(() => {})
}
window.addEventListener('input', () => setDirty(true), true)
try {
  const info = await call('data')
  const { data, preview, pages } = info
  let currentPage = ''
  let snapshot = data
  const studio = Object.freeze({
    get data() {
      return snapshot
    },
    get page() {
      return currentPage
    },
    preview,
    async navigate(page) {
      if (!pages.includes(page)) throw Error('未注册的页面')
      await call('navigate', page)
    },
    setDirty,
    async save(next) {
      await call('save', { data: next })
      snapshot = next
      setDirty(false)
    },
  })
  const { default: App, Space, pages: components = {}, actions = {} } = await import('./App.tsx')
  if (info.records) document.getElementById('root').classList.add('project-home-shell')
  const renderer = createRoot(document.getElementById('root'), { onUncaughtError: report })
  if (pages.length) {
    if (info.records) initSpace(info, call, setDirty)
    const DefaultPage = info.records
      ? (await import('./space-views/PersonalDiaryHome.tsx')).PersonalDiaryHome
      : null
    if (info.records && typeof DefaultPage !== 'function') throw Error('缺少 PersonalDiaryHome')
    for (const name of pages) {
      if (
        (name.startsWith('custom:') || name === '应用') &&
        !Object.hasOwn(components, name) &&
        typeof App !== 'function'
      )
        throw Error('缺少页面组件')
    }
    let previous = ''
    async function poll() {
      const route = await call('route')
      const next = JSON.stringify(route)
      if (previous !== next) {
        previous = next
        currentPage = route.page
        const custom = currentPage.startsWith('custom:') || currentPage === '应用'
        if (currentPage && info.records && !route.actionOnly) setRoute(route)
        const Action = Object.hasOwn(actions, currentPage) ? actions[currentPage] : null
        const toolbar = Action
          ? createElement(
              'div',
              { className: 'space-inline-actions', key: currentPage },
              createElement(Action, { studio, page: currentPage }),
            )
          : null
        if (route.actionOnly && info.parts?.[currentPage]) {
          const module = await import('./' + info.parts[currentPage])
          renderer.render(
            createElement(
              'div',
              { className: 'space-inline-actions' },
              createElement(module.__SpaceLocalPart, { key: currentPage }),
            ),
          )
          setTimeout(() => poll().catch(report), 140)
          return
        }
        if (route.actionOnly) {
          if (!toolbar) throw Error('缺少页面操作组件')
          renderer.render(toolbar)
          setTimeout(() => poll().catch(report), 140)
          return
        }
        const Page = Object.hasOwn(components, currentPage)
          ? components[currentPage]
          : custom
            ? App
            : DefaultPage
        const props = { studio, page: currentPage, date: route.date, Page }
        const content = !currentPage
          ? null
          : Space
            ? createElement(Space, props)
            : createElement(Page, { ...props, key: custom ? currentPage : 'space' })
        const body =
          !currentPage || custom || Space
            ? content
            : createElement('div', { className: 'workspace-home personal-workspace-home' }, content)
        const css = info.pageStyles?.[currentPage]
        renderer.render(
          createElement(
            Fragment,
            null,
            toolbar,
            body,
            css ? createElement('style', null, css) : null,
          ),
        )
      }
      setTimeout(() => poll().catch(report), 140)
    }
    await call('ready')
    await poll()
  } else {
    function Mounted() {
      useLayoutEffect(() => {
        void call('ready')
      }, [])
      return createElement(App, { studio })
    }
    renderer.render(createElement(Mounted))
  }
} catch {
  report()
}
