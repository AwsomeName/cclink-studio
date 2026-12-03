import { useCallback, useEffect, useState } from 'react'
import type { LegacyPartGroup, PartSnapshot, PartVersion } from '@shared/cad/part'
import type { PartListItem } from '@shared/ipc/cad'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { ModelViewer } from '../../components/workbench/ModelViewer'
import { useTabStore } from '../../stores/tab-store'
import './part-view.css'

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function formatTime(ms: number): string {
  if (!ms) return ''
  const date = new Date(ms)
  const today = new Date()
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === today.toDateString()) return `今天 ${time}`
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}

export function openPartTab(part: { dir: string; name: string }, workspaceRef?: WorkspaceRef) {
  useTabStore.getState().openTab({
    type: 'part',
    title: part.name,
    icon: '◇',
    filePath: part.dir,
    workspaceRef,
  })
}

/** Without a part directory: pick, adopt or create a part. */
function PartChooser({ workspaceRef }: { workspaceRef?: WorkspaceRef }): React.ReactElement {
  const [parts, setParts] = useState<PartListItem[] | null>(null)
  const [groups, setGroups] = useState<LegacyPartGroup[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [newName, setNewName] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void Promise.all([
      window.cclinkStudio.cad.listParts(),
      window.cclinkStudio.cad.listLegacyPartGroups(),
    ])
      .then(([listed, legacy]) => {
        setParts(listed)
        setGroups(legacy)
      })
      .catch((e) => setError(errorText(e)))
  }, [])

  const run = async (action: () => Promise<PartSnapshot>) => {
    setError('')
    try {
      const part = await action()
      openPartTab(part, workspaceRef)
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <section className="part-chooser">
      <h2>零件</h2>
      {error && <p className="part-error">{error}</p>}
      {parts && parts.length > 0 && (
        <ul className="part-chooser-list">
          {parts.map((part) => (
            <li key={part.dir}>
              <button onClick={() => openPartTab(part, workspaceRef)}>{part.name}</button>
            </li>
          ))}
        </ul>
      )}
      {parts && parts.length === 0 && groups.length === 0 && (
        <p className="part-muted">还没有零件。新建一个，或先用产品造型生成外形。</p>
      )}
      <form
        className="part-chooser-row"
        onSubmit={(event) => {
          event.preventDefault()
          if (newName.trim()) void run(() => window.cclinkStudio.cad.createPart(newName.trim()))
        }}
      >
        <input
          value={newName}
          placeholder="零件名，例如 底座"
          aria-label="新零件名"
          onChange={(event) => setNewName(event.target.value)}
        />
        <button type="submit">新建零件</button>
      </form>
      {groups.length > 0 && (
        <>
          <h3>以前生成的版本</h3>
          <p className="part-muted">
            这些版本还没归入零件。起个名字归为零件，原来的文件夹不会移动。
          </p>
          {groups.map((group) => {
            const name = names[group.rootId] ?? group.inferredName
            return (
              <form
                key={group.rootId}
                className="part-chooser-row"
                onSubmit={(event) => {
                  event.preventDefault()
                  void run(() =>
                    window.cclinkStudio.cad.adoptLegacyPartGroup(group.rootId, name.trim()),
                  )
                }}
              >
                <span className="part-group-meta">
                  {group.versionCount} 个版本 · 最近 {formatTime(group.latestAt)}
                </span>
                <input
                  value={name}
                  aria-label="零件名"
                  onChange={(event) =>
                    setNames((all) => ({ ...all, [group.rootId]: event.target.value }))
                  }
                />
                <button type="submit" disabled={!name.trim()}>
                  归为零件
                </button>
              </form>
            )
          })}
        </>
      )}
    </section>
  )
}

function VersionRow({
  version,
  part,
  selected,
  onSelect,
}: {
  version: PartVersion
  part: PartSnapshot
  selected: boolean
  onSelect: () => void
}): React.ReactElement {
  const parent = part.versions.find((v) => v.id === version.parentId)
  const isCurrent = version.id === part.currentVersionId
  const isSuggested = !part.currentVersionId && version.id === part.suggestedCurrentId
  return (
    <li>
      <button
        className={`part-version ${selected ? 'selected' : ''} ${isCurrent ? 'current' : ''}`}
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
      >
        <span className="part-version-head">
          <span className="part-version-label">{version.label}</span>
          {isCurrent && <span className="part-badge current">当前</span>}
          {isSuggested && <span className="part-badge">建议</span>}
        </span>
        <span className="part-version-brief" title={version.brief}>
          {version.brief}
        </span>
        <span className="part-version-meta">
          {parent
            ? `← ${parent.label.split('·').pop()}`
            : version.parentId
              ? '← 上一版不见了'
              : '初版'}
          {version.evidence ? ` · ${version.evidence}` : ''}
          {version.createdAt ? ` · ${formatTime(version.createdAt)}` : ''}
        </span>
      </button>
    </li>
  )
}

export function PartView({
  partDir,
  tabId,
  workspaceRef,
}: {
  partDir?: string
  tabId: string
  workspaceRef?: WorkspaceRef
}): React.ReactElement {
  const updateTabTitle = useTabStore((state) => state.updateTabTitle)
  const [part, setPart] = useState<PartSnapshot | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    if (!partDir) return
    try {
      const loaded = await window.cclinkStudio.cad.getPart(partDir)
      setPart(loaded)
      setError('')
      setSelectedId((id) =>
        id && loaded.versions.some((v) => v.id === id) ? id : loaded.suggestedCurrentId,
      )
    } catch (e) {
      setError(errorText(e))
    }
  }, [partDir])

  useEffect(() => {
    void load()
    // Pick up versions written outside this Tab when the window regains focus.
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  useEffect(() => {
    if (part && useTabStore.getState().tabs.find((t) => t.id === tabId)?.title !== part.name)
      updateTabTitle(tabId, part.name)
  }, [part, tabId, updateTabTitle])

  if (!partDir) return <PartChooser workspaceRef={workspaceRef} />
  if (!part)
    return (
      <section className="part-chooser">
        {error ? (
          <p className="part-error">{error}</p>
        ) : (
          <p className="part-muted">正在读取零件…</p>
        )}
      </section>
    )

  const selected = part.versions.find((v) => v.id === selectedId) ?? null
  const current = part.versions.find((v) => v.id === part.currentVersionId) ?? null

  const setCurrent = async (id: string) => {
    setSaving(true)
    try {
      setPart(await window.cclinkStudio.cad.setPartCurrentVersion(part.dir, id))
      setError('')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="part-view">
      <header className="part-header">
        <strong>{part.name}</strong>
        <span className="part-muted">
          {current ? `当前：${current.label}` : '还没确认当前版本'} · {part.versions.length} 个版本
        </span>
        <span className="part-spacer" />
        {selected && selected.id !== part.currentVersionId && (
          <button disabled={saving} onClick={() => void setCurrent(selected.id)}>
            把{selected.label.split('·').pop()}设为当前
          </button>
        )}
      </header>
      {error && <p className="part-error">{error}</p>}
      {part.issues.length > 0 && (
        <ul className="part-issues">
          {part.issues.map((issue, index) => (
            <li key={index}>
              {issue.kind === 'missing'
                ? issue.referencedBy === 'current'
                  ? `之前确认的当前版本（${issue.id.slice(0, 8)}）不见了，请重新选一版`
                  : `有版本的上一版（${issue.id.slice(0, 8)}）不见了`
                : `${issue.folder.split('/').pop()} 读不出来：${issue.reason}`}
            </li>
          ))}
        </ul>
      )}
      <div className="part-body">
        <aside className="part-versions" aria-label="版本列表">
          {part.versions.length === 0 ? (
            <p className="part-muted">还没有版本。</p>
          ) : (
            <ul>
              {part.versions.map((version) => (
                <VersionRow
                  key={version.id}
                  version={version}
                  part={part}
                  selected={version.id === selectedId}
                  onSelect={() => setSelectedId(version.id)}
                />
              ))}
            </ul>
          )}
        </aside>
        <main className="part-preview">
          {selected?.previewPath ? (
            <ModelViewer
              key={selected.previewPath}
              filePath={selected.previewPath}
              title={selected.label}
            />
          ) : (
            <p className="part-muted">选一个版本查看。</p>
          )}
        </main>
      </div>
    </div>
  )
}
