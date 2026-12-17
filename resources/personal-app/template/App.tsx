// 「我的空间」的首页、页面顺序和显示文字。id 是稳定的页面标识。
// 可注册多个 custom: 页面，或用 pages 替换已有页面，详见 README.md。
export const space = {
  version: 1,
  home: '今天',
  calendar: true,
  pages: [
    { id: '今天' },
    { id: '主页' },
    { id: '日记' },
    { id: '计划' },
    { id: '事务' },
    { id: '文件' },
    { id: '科技日报', short: '日报' },
    { id: '定时整理', short: '定时' },
    { id: '财务' },
    { id: '健康' },
    { id: '饮食' },
    { id: '心理' },
    { id: 'Git', label: '同步' },
  ],
}

// 在这里调整所有页面的公共布局。Page 为当前页面组件。
export function Space({
  Page,
  page,
  studio,
}: {
  Page: React.ComponentType<{ studio: unknown; page: string }>
  page: string
  studio: unknown
}) {
  const body = <Page page={page} studio={studio} />
  if (page.startsWith('custom:') || page === '应用') return body
  return <div className="workspace-home personal-workspace-home">{body}</div>
}
