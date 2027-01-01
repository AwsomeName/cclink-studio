import { useState, useEffect, useCallback } from 'react'
import type { DesignResult } from '@shared/cad/speaker-fit'
import type { Tab } from '../../../types'
import { useTabStore } from '../../../stores/tab-store'
import { useAgentStore } from '../../../stores/agent-store'
import { DirectorySession } from '../../agent-conversations/directory-capability'
import { useBoundTab } from '../../agent-conversations/bound-tab-context'
import { HistoryList } from '../../writing/WritingSidebar'
import { openDesign, designDocuments } from './design-navigation'
import { ProductAssembly } from './ProductAssembly'
import { StepPicker } from './StepEntry'
import { PartEditTop, usePartEdit } from './PartEdit'
import './design-view.css'

export function DesignLibrary({ root }: { root: string }) {
  const [items, setItems] = useState<{ path: string; title: string }[]>([])
  const active = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId && t.type === 'product-design')?.filePath,
  )
  const [error, setError] = useState('')
  useEffect(() => {
    let ticket = 0
    const scan = async () => {
      const key = ++ticket
      const rows = await window.cclinkStudio.fs.readDir(root + '/产品设计').catch(() => [])
      const paths = await Promise.all(
        rows
          .filter((r) => r.type === 'directory' && !r.symbolicLink && !r.name.startsWith('.'))
          .map(async (r) => {
            try {
              const file = await window.cclinkStudio.fs.stat(r.path + '/design.json')
              if (file.type !== 'file') return null
              const snapshot = await designDocuments
                .read({ path: r.path + '/design.json' })
                .catch(() => null)
              return { path: r.path, title: snapshot?.document.title ?? r.name }
            } catch {
              return null
            }
          }),
      )
      if (ticket === key) setItems(paths.filter((item) => item !== null))
    }
    const refresh = () => void scan().catch((e) => setError(String(e)))
    refresh()
    const off = designDocuments.onChanged((r) => {
      if (root === r) refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      ticket++
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [root, active])
  return (
    <section className="writing-sidebar board-sidebar design-library">
      <div className="sidebar-header">已有零件 · 产品设计</div>
      {items.map(({ path, title }) => (
        <button
          className={path === active ? 'current' : ''}
          key={path}
          onClick={() => openDesign(root, path, undefined, title)}
        >
          {title}
        </button>
      ))}
      {error && <p>{error}</p>}
      <ProductAssembly root={root} documents={designDocuments} />
      <StepPicker root={root} />
      <StepPicker root={root} purpose="part" />
      <button
        onClick={() =>
          useTabStore.getState().openTab({
            type: 'product-shape',
            title: '新建产品造型',
            icon: '◇',
            workspaceRef: { kind: 'local', path: root },
          })
        }
      >
        新建设计 · 简单造型
      </button>
      <HistoryList root={root} mode="part-edit" />
    </section>
  )
}

type Migration = Extract<DesignResult, { kind: 'migrate' }>
export function MigrateDesign({ path, root, hash }: { path: string; root: string; hash: string }) {
  const [preview, setPreview] = useState<Migration>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [replacement, setReplacement] = useState<string>()
  const [expanded, expand] = useState(false)
  const run = async (check: boolean, next = replacement) => {
    setBusy(true)
    setError('')
    setPreview(undefined)
    expand(true)
    try {
      const r = await window.cclinkStudio.cad.designStep({
        kind: 'migrate',
        path,
        expectedHash: hash,
        preview: check,
        replacement: next,
      })
      if (!r.success) throw Error(r.error)
      if (r.data.kind !== 'migrate') throw Error('转换结果不匹配')
      setPreview(r.data)
      if (!check && useTabStore.getState().getActiveTab()?.filePath === path)
        openDesign(root, r.data.path, undefined, r.data.data.title)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void run(true)
  }, [path, hash])
  return (
    <div className="design-check">
      <button
        disabled={busy}
        onClick={() => {
          if (preview || error) expand(!expanded)
          else void run(true)
        }}
      >
        {busy ? '核对中…' : preview?.existing ? '已转换' : '转为结构设计'}
      </button>
      {expanded && (
        <>
          {preview && (
            <>
              <div>原件 {preview.data.source.path} · SHA-256 一致</div>
              <div>
                版本文件与采纳记录一致 ·{' '}
                {preview.data.versions.map((v) => v.file).join('、') || '仅工作副本'}
              </div>
              <div>装配 · {preview.data.assembly?.map((i) => i.path).join('、') || '无'}</div>
              <div>
                喇叭试装 ·{' '}
                {preview.data.trials
                  .map((t) => [t.receipt.file, ...t.results.map((r) => r.outcome)].join(' '))
                  .join('、') || '无'}
              </div>
              <button className="primary" disabled={busy} onClick={() => void run(false)}>
                {preview.existing ? '打开已有设计' : '新建 design.json 并进入设计'}
              </button>
            </>
          )}
          {error && (
            <aside role="alert">
              已停止转换 · {error}
              <br />
              请核对原文件和零件目录，原文保留。
              <button disabled={busy} onClick={() => void run(true)}>
                重新核对
              </button>
              {(error.includes('原件路径缺失') || replacement) && (
                <StepPicker
                  root={root}
                  purpose="source"
                  onSelect={(p) => {
                    setReplacement(p)
                    void run(true, p)
                  }}
                />
              )}
            </aside>
          )}
        </>
      )}
    </div>
  )
}

export function DesignView({ root, dir, tab }: { root: string; dir: string; tab: Tab }) {
  const path = dir + '/design.json'
  const [snapshot, setSnapshot] = useState<Extract<DesignResult, { kind: 'readDesign' }>>()
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const reload = useCallback(() => setRefresh((n) => n + 1), [])
  const id = useBoundTab((s) => (s?.tabId === tab.id ? s.conversationId : undefined))
  const run = useAgentStore((s) => (id ? s.conversations[id]?.activeRunId : null))
  useEffect(() => {
    let live = true
    void designDocuments
      .read({ path })
      .then((r) => {
        if (live) {
          setSnapshot(r)
          setError('')
        }
      })
      .catch((e) => {
        if (live) {
          setSnapshot(undefined)
          setError(String(e))
        }
      })
    const off = designDocuments.onChanged((r) => {
      if (r === root) reload()
    })
    window.addEventListener('focus', reload)
    return () => {
      live = false
      off()
      window.removeEventListener('focus', reload)
    }
  }, [path, root, refresh, run, reload])
  const part = usePartEdit(
    path,
    root,
    dir.slice(root.length + 1),
    snapshot?.hash + ':' + refresh + ':' + run,
    !!snapshot,
    snapshot?.document.versions.at(-1)?.file,
  )
  if (!snapshot)
    return (
      <p>
        {error || '正在读取设计…'}
        {error && <button onClick={reload}>重试</button>}
      </p>
    )
  const doc = snapshot.document
  return (
    <div className="design-view">
      <DirectorySession tab={tab} dir={dir} root={root} />
      <PartEditTop
        taskPath={path}
        title={doc.title}
        hash={snapshot.hash}
        root={root}
        partDir={dir}
        records={doc.records}
        assembly={doc.assembly}
        state={part}
        design={doc}
        tab={tab}
        running={!!run}
        reload={reload}
      />
    </div>
  )
}
