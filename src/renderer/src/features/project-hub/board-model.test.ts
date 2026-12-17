import { expect, it } from 'vitest'
import type { HubOverview } from '@shared/project-hub'
import { journalFacts, projectCards, projectContent, dateTime } from './board-model'

it('uses dated journal task evidence, ignores code samples, and preserves negative test outcomes', () => {
  const result = journalFacts(
    '## 进展\n|方向|进展|边界|\n|---|---|---|\n|安装|完成实验|未通过验收|\n## 已完成\n- 测试待验证\n- [x] 工作台\n~~~\n- [x] 示例\n~~~\n## 下一步\n1. 复测',
  )
  expect(result).toEqual({
    progress: ['安装 · 完成实验 · 未通过验收'],
    done: ['工作台'],
    todo: ['复测'],
  })
  expect(dateTime('2026-12-16T18:23:00Z')).toBe('2026-12-17 02:23')
})
it('keeps journal references distinct from registry, scopes source paths, and never infers completion from Git', () => {
  const path = 'journals/App/2026-12-12/研发记录.md'
  const data: HubOverview = {
    directory: '',
    readAt: 1,
    issues: [],
    repository: 'demo/hub',
    projects: [{ id: 'app', state: 'unlinked', scope: '工作台', repo: null }],
    changes: [],
    files: [path, 'journals/AppPro/x.md'],
    documents: { [path]: '# 标题\n- [ ] 复测' },
    posts: ['app:demo.md', 'other:f.md', path, 'journals/AppPro/x.md'].map((path) => ({
      path,
      platform: '',
      article: '',
      time: '',
      result: '',
    })),
    histories: {
      'demo/app': {
        repo: 'demo/app',
        branch: 'main',
        checkedAt: 1,
        commits: [{ sha: 'a'.repeat(40), date: '2026-12-16T23:23:00Z', title: '完成发布' }],
      },
    },
    catalog: { repository: 'demo/hub', cards: [{ id: 'app', reference: 'demo/app' }] },
  }
  const p = projectCards(data)[0]
  expect(p.unconfirmed).toBe(true)
  const content = projectContent(p, data)
  expect(content.done).toEqual([])
  expect(content.posts.length).toBe(2)
  expect(content.todo).toEqual(['复测'])
  expect(content.logs[0].title).toBe('标题')
})
