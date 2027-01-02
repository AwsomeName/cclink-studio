import { useEffect, useRef, useState } from 'react'
import { localWorkspaceRef, workspaceRefLabel } from '@shared/workspace-ref'
import { isFixedSpacePath } from '@shared/fixed-spaces'
import {
  memoryAgents,
  isMemorySearchProject,
  type Agent,
  type MemoryView,
  type SearchTestResult,
} from '@shared/personal-memory'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
import type { Run } from './DeploymentPanel'

export const agentLabels = {
  codex: '本机 Codex',
  'claude-code': '内置 Claude',
  'claude-local': '本机 Claude',
  opencode: 'OpenCode',
  agy: '本机 agy',
}
const status = {
  disabled: '当前范围仅本机检索',
  ok: '云端混合检索已返回',
  monthly_limit: '已达本月上限',
  rate_limited: '云端限流',
  permission: '请核对运行权限',
  timeout: '云端超时',
  offline: '云端不可用',
}
export function SearchTest({ data, run }: { data: MemoryView; run: Run }) {
  const paths = useOpenProjectsStore((s) => s.openProjectPaths)
  const fixed = useFixedSpacesStore((s) => s.spaces)
  const source = useAppPageStore((s) => s.memoryReturnTarget)
  const [eligible, setEligible] = useState<string[]>([])
  useEffect(() => {
    let live = true
    void Promise.all(
      paths
        .filter((path) => !isFixedSpacePath(fixed, path))
        .map(async (path) => {
          try {
            const s = await window.cclinkStudio.workspaceState.getSettings(path)
            if (isMemorySearchProject(s)) return path
          } catch {
            return
          }
        }),
    ).then((items) => {
      if (live) setEligible(items.filter((v): v is string => !!v))
    })
    return () => {
      live = false
    }
  }, [paths, fixed])
  const options = data.workspaces.filter(
    (w) =>
      paths.includes(w.path) &&
      eligible.includes(w.path) &&
      data.workspaces.filter((v) => v.id === w.id).length === 1,
  )
  const [selected, choose] = useState<string>()
  const workspace =
    options.find((w) => w.id === selected)?.id ??
    options.find((w) => source?.kind === 'local' && w.path === source.path)?.id ??
    options[0]?.id
  const [agent, setAgent] = useState<Agent>('codex')
  const [query, fill] = useState('工作总结的固定格式')
  const [result, show] = useState<SearchTestResult>()
  const [error, notify] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  const k = data.knowledge
  const disabled = !workspace
    ? '请先打开普通本地项目。'
    : !k.ready || !k.indexed
      ? '请先启用知识库并等待至少一条记忆完成索引。'
      : ''
  useEffect(() => {
    show(undefined)
    notify('')
    setBusy(false)
    return () => {
      request.current++
    }
  }, [agent, workspace, query, data.revision, k.instance, disabled])
  const test = async () => {
    if (busy || !workspace || disabled || !query.trim()) return
    const ticket = ++request.current
    show(undefined)
    notify('')
    setBusy(true)
    try {
      const reply = await window.cclinkStudio.personalApp.memory({
        op: 'searchTest',
        query,
        agent,
        workspace,
        revision: data.revision,
      })
      if (ticket !== request.current) return
      if ('searchTest' in reply && reply.searchTest.revision === data.revision)
        show(reply.searchTest)
      else notify('error' in reply ? reply.error : '范围已变化，请重新测试。')
    } catch {
      if (ticket === request.current) notify('检索服务暂不可用。')
    } finally {
      if (ticket === request.current) {
        setBusy(false)
        void run({ op: 'list' })
      }
    }
  }
  return (
    <section className="pm-test">
      <strong>实时检索自测</strong>
      <p>
        按所选项目和 Agent 范围检索，不发送给模型。查询词可能发往
        Cloudflare，云端尝试失败也计入本机每月 900 次软上限，可能产生费用。
      </p>
      <div className="pm-row">
        <select
          aria-label="测试项目"
          title={options.find((w) => w.id === workspace)?.path}
          value={workspace ?? ''}
          onChange={(e) => choose(e.target.value)}
        >
          {!options.length && <option value="">无可用项目</option>}
          {options.map((w) => (
            <option key={w.id} value={w.id} title={w.path}>
              {workspaceRefLabel(localWorkspaceRef(w.path))}
            </option>
          ))}
        </select>
        <select
          aria-label="测试 Agent"
          value={agent}
          onChange={(e) => setAgent(e.target.value as Agent)}
        >
          {memoryAgents.map((a) => (
            <option key={a} value={a}>
              {agentLabels[a]}
            </option>
          ))}
        </select>
      </div>
      <div className="pm-row">
        <input
          aria-label="试问"
          value={query}
          maxLength={300}
          onChange={(e) => fill(e.target.value)}
          placeholder="输入不含原文关键字的中文问句…"
        />
        <button
          className="primary"
          disabled={!!disabled || busy || !query.trim()}
          onClick={() => void test()}
        >
          {busy ? '检索中…' : '测试检索'}
        </button>
      </div>
      <div className="pm-row">
        <small>快捷试问</small>
        {['工作总结的固定格式', '原型用浅色还是深色', '周报'].map((q) => (
          <button key={q} onClick={() => fill(q)}>
            {q}
          </button>
        ))}
      </div>
      {disabled && <small>{disabled}</small>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div role="status">
          {status[result.cloud]} · {result.elapsedMs} ms · 命中 {result.results.length} 条
          {result.note && <p>{result.note}</p>}
          {result.results.map((r) => (
            <div className="pm-result" key={r.id}>
              <strong>{r.title}</strong> · {r.folder} · v{r.version}{' '}
              <span className={'pm-repo-badge ' + (r.via === 'local' ? '' : 'good')}>
                via: {r.via}
              </span>
              <p>{r.excerpt}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
