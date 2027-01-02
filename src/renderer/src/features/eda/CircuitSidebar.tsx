import { useEffect, useState } from 'react'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { showBoundChat } from '../agent-conversations/project-conversations'
import { openCircuitFile } from './circuit-navigation'
import './circuit.css'

import { boardStem, circuitEntries } from './circuit-model'
export function CircuitSidebar({ root }: { root: string }) {
  const [dir, setDir] = useState(root)
  const [layers, setLayers] = useState<Record<string, ReturnType<typeof circuitEntries>>>({})
  const [refresh, setRefresh] = useState(0),
    [error, setError] = useState(''),
    [pending, setPending] = useState(true)
  const [name, setName] = useState<string | null>(null),
    [creating, setCreating] = useState(false)
  const [creationError, setCreationError] = useState('')
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const file = tab?.circuitRoot ?? tab?.filePath
  const active = file && /\.kicad_(pcb|sch)$/i.test(file) ? boardStem(file) : null
  const activeDir = active?.slice(0, active.lastIndexOf('/'))
  useEffect(() => {
    if (activeDir && (activeDir === root || activeDir.startsWith(root + '/'))) setDir(activeDir)
  }, [root, activeDir])
  useEffect(() => {
    let live = true
    setPending(true)
    setError('')
    window.cclinkStudio.fs
      .readDir(dir, true)
      .then((entries) => {
        if (live) setLayers((prev) => ({ ...prev, [dir]: circuitEntries(entries) }))
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
      .finally(() => {
        if (live) setPending(false)
      })
    return () => {
      live = false
    }
  }, [dir, refresh])
  const layer = layers[dir]
  async function create() {
    const title = name?.trim()
    if (
      !title ||
      /[/\\:*?"<>|\x00-\x1f]/.test(title) ||
      title.startsWith('.') ||
      title.endsWith('.')
    ) {
      setCreationError('请填写不含路径和特殊符号的工程名')
      return
    }
    const target = captureActiveWorkspaceTarget()
    setCreating(true)
    setCreationError('')
    const path = dir + '/' + title
    try {
      await window.cclinkStudio.eda.createCircuitProject(path + '.kicad_pro')
      if (isWorkspaceTargetCurrent(target)) {
        setName(null)
        await openCircuitFile(path + '.kicad_sch')
      }
    } catch (e) {
      setCreationError(String(e).replace(/^.*Error: /, ''))
    } finally {
      if (isWorkspaceTargetCurrent(target)) void useFsStore.getState().refreshDir(dir)
      setCreating(false)
      setRefresh((n) => n + 1)
    }
  }
  const boards = Object.entries(layers).flatMap(([path, items]) =>
    path === dir && error ? [] : items.boards,
  )
  return (
    <section className="circuit sidebar-circuits">
      <p className="circuit-note">电路设计负责画图与准备下单文件。硬件生产用于检查已有生产资料。</p>
      <div className="circuit-scroll">
        {boards.map(({ stem, pcb, sch, pro }) => (
          <article key={stem} className={active === stem ? 'selected' : ''}>
            <header>
              <strong>{stem.split('/').pop()}</strong>
              <small>KiCad</small>
            </header>
            {stem.slice(0, stem.lastIndexOf('/')) !== root && (
              <p>{stem.slice(root.length + 1, stem.lastIndexOf('/'))}</p>
            )}
            {(!sch || !pcb) && (
              <p>
                {!sch ? '缺少电路图 ' : ''}
                {!pcb ? '缺少板子文件' : ''}
                {!pro && !pcb ? ' · 可能是子图' : ''}
              </p>
            )}
            <div className="circuit-pair">
              <button disabled={!sch} onClick={() => sch && openCircuitFile(sch)}>
                看电路图
              </button>
              <button disabled={!pcb} onClick={() => pcb && openCircuitFile(pcb)}>
                看板子
              </button>
            </div>
            <button
              className="circuit-order"
              disabled={!pcb}
              onClick={() => pcb && openCircuitFile(pcb, { kind: 'export', mode: 'jlc' })}
            >
              准备下单文件
            </button>
          </article>
        ))}
        {dir !== root && (
          <button onClick={() => setDir(dir.slice(0, dir.lastIndexOf('/')))}>
            上一级 · {dir.slice(root.length + 1)}
          </button>
        )}
        {pending ? (
          <p>正在读取本层目录…</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : (
          layer && (
            <>
              {!layer.boards.length && (
                <p>本层目录没有找到 KiCad 电路板工程。可以新建工程，或放入已有工程后刷新。</p>
              )}
              {!!layer.folders.length && <p>点开文件夹，查看下一层</p>}
              {layer.folders.map((folder) => (
                <button key={folder} className="circuit-folder" onClick={() => setDir(folder)}>
                  › {folder.split('/').pop()}
                </button>
              ))}
            </>
          )
        )}
        {name === null ? (
          <button
            className="primary"
            onClick={() => {
              setCreationError('')
              setName('')
            }}
          >
            新建 KiCad 工程
          </button>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void create()
            }}
          >
            <label>
              工程名
              <input
                aria-label="工程名"
                disabled={creating}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="circuit-pair">
              <button type="submit" disabled={creating}>
                创建
              </button>
              <button
                type="button"
                disabled={creating}
                onClick={() => {
                  setName(null)
                  setCreationError('')
                }}
              >
                取消
              </button>
            </div>
          </form>
        )}
        {creationError && <p role="alert">{creationError}</p>}
        <button
          className="circuit-refresh"
          onClick={() => {
            void useFsStore.getState().refreshDir(dir)
            setLayers({})
            setRefresh((n) => n + 1)
          }}
        >
          放入已有工程后刷新
        </button>
      </div>
      {active && <button onClick={showBoundChat}>{active.split('/').pop()}（本机）对话</button>}
    </section>
  )
}
