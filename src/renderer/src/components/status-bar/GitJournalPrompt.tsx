import { useEffect, useRef, useState } from 'react'
import type { GitRepositorySnapshot } from '@shared/git'
import {
  PROJECT_JOURNAL_DIR,
  appendJournalDone,
  journalRelativePath,
  journalTemplate,
} from '@shared/project-journal'
import { editorSessionState } from '../../features/editor-save-target'
import { useEditorStore } from '../../stores/editor-store'
import { useGitStore } from '../../stores/git-store'
import { localDay, readPreviousJournal } from '../../features/workspace-open/ProjectProgressView'
import { readForWrite, writeDay } from '../../features/workspace-open/DiaryAffairsView'
import {
  affairKey,
  parseAffairsSection,
  plainText,
  writeAffair,
} from '../../features/workspace-open/diary-affairs'
import { requestJournalDraft, type JournalDraft } from './journal-draft'
import './git-journal-prompt.css'

/**
 * Commit-time journal check (docs/features/project-journal.md §5): when the project keeps a
 * journal and today's journal is not part of this commit, offer one line for 「今天做了什么」.
 * Writing it adds the journal to the same commit; skipping is always allowed. Nothing here
 * blocks committing, and commits made outside Studio are not checked.
 */
export function GitJournalPrompt({
  snapshot,
  message,
  fallbackMessage,
  selectedPaths,
  disabled,
}: {
  snapshot: GitRepositorySnapshot
  message: string
  fallbackMessage: string
  selectedPaths: string[]
  disabled: boolean
}): React.ReactElement | null {
  const root = snapshot.workspacePath.replace(/\/+$/, '')
  const [enabled, setEnabled] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<JournalDraft | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [drafting, setDrafting] = useState(false)
  const abort = useRef<AbortController | null>(null)
  // Closing the commit window stops a draft still running.
  useEffect(() => () => abort.current?.abort(), [])
  useEffect(() => {
    let alive = true
    void window.cclinkStudio.fs.stat(`${root}/${PROJECT_JOURNAL_DIR}`).then(
      () => alive && setEnabled(true),
      () => alive && setEnabled(false),
    )
    return () => {
      alive = false
    }
  }, [root])
  if (!enabled || skipped) return null
  const today = localDay()
  const relative = journalRelativePath(today)
  const change = snapshot.changes.find((item) => item.path === relative)
  const included = Boolean(change && (change.stagedStatus || selectedPaths.includes(relative)))
  const others = snapshot.changes.some((item) => item.path !== relative)
  if (included || !others) return null
  const includeJournal = async (): Promise<void> => {
    await useGitStore.getState().refresh()
    const git = useGitStore.getState()
    git.acceptLatestDialogSnapshot()
    // Keep what was chosen (as still valid after the refresh) and add today's journal.
    git.setCommitPaths([...useGitStore.getState().selectedCommitPaths, relative])
  }
  const run = (action: () => Promise<void>): void => {
    setBusy(true)
    setError('')
    void action()
      .catch((e) => setError(String(e instanceof Error ? e.message : e)))
      .finally(() => setBusy(false))
  }
  if (change)
    return (
      <div className="git-journal-prompt" role="status">
        <span>今天的日志有改动，还没放进这次提交</span>
        <button type="button" disabled={busy || disabled} onClick={() => run(includeJournal)}>
          一起提交
        </button>
        <button type="button" onClick={() => setSkipped(true)}>
          本次跳过
        </button>
        {error && <span role="alert">{error}</span>}
      </div>
    )
  const line = text ?? (message.trim() || fallbackMessage)
  const path = `${root}/${relative}`
  /** Today's journal as it would be written: the file, or a new day carrying the newest table. */
  const readToday = async (): Promise<string> => {
    const previous = await readPreviousJournal(root, today)
    return (await readForWrite(path, journalTemplate(today, previous))).content
  }
  const startDraft = (): void => {
    const controller = new AbortController()
    abort.current = controller
    setDrafting(true)
    setError('')
    void (async () => {
      const rows = parseAffairsSection(await readToday())?.rows ?? []
      const committed = snapshot.changes.filter(
        (item) =>
          item.path !== relative && (item.stagedStatus || selectedPaths.includes(item.path)),
      )
      return requestJournalDraft({
        root,
        project: root.split('/').pop() ?? root,
        message: message.trim() || fallbackMessage,
        changes: committed,
        rows,
        signal: controller.signal,
      })
    })()
      .then((result) => {
        if (controller.signal.aborted) return
        setDraft(result)
        setPicked(result.updates.map((item) => affairKey(item.group, item.name)))
        if (result.done) setText(result.done)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e instanceof Error ? e.message : e))
      })
      .finally(() => {
        if (abort.current === controller) abort.current = null
        setDrafting(false)
      })
  }
  const cancelDraft = (): void => {
    abort.current?.abort()
    abort.current = null
    setDrafting(false)
  }
  const chosen = (draft?.updates ?? []).filter((item) =>
    picked.includes(affairKey(item.group, item.name)),
  )
  const write = async (): Promise<void> => {
    const session = editorSessionState(useEditorStore.getState().files, path)
    if (session.dirty || session.conflict)
      throw new Error('今天的日志在编辑器里有未保存的修改，先保存再写入')
    let content = appendJournalDone(await readToday(), line)
    // 进展 updates the user kept; 目标 and 计划 stay as the journal has them.
    for (const update of chosen) {
      const row = parseAffairsSection(content)?.rows.find(
        (item) => affairKey(item.group, item.name) === affairKey(update.group, update.name),
      )
      if (!row) continue
      content = writeAffair(content, {
        group: row.group,
        name: row.name,
        goal: row.goal,
        progress: update.progress,
        plan: row.plan,
      }).content
    }
    await writeDay(path, content)
    if (useEditorStore.getState().files[path])
      await useEditorStore.getState().checkExternalChange(path)
    await includeJournal()
  }
  return (
    <div className="git-journal-prompt" role="group" aria-label="补日志">
      <div className="h">
        今天的日志还没记这次提交
        {draft && (
          <span className="chip">{line === draft.done ? 'Agent 起草' : 'Agent 起草 · 你改过'}</span>
        )}
      </div>
      <label>
        <span>今天做了什么</span>
        <input
          type="text"
          aria-label="今天做了什么"
          value={line}
          maxLength={300}
          disabled={busy || disabled || drafting}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {draft && draft.updates.length > 0 && (
        <fieldset className="updates" aria-label="起草的进展更新">
          <legend>同时更新这些事项的进展（取消勾选就不改）</legend>
          {draft.updates.map((item) => {
            const key = affairKey(item.group, item.name)
            return (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={picked.includes(key)}
                  disabled={busy}
                  aria-label={`更新 ${plainText(item.name)} 的进展`}
                  onChange={() =>
                    setPicked(
                      picked.includes(key)
                        ? picked.filter((value) => value !== key)
                        : [...picked, key],
                    )
                  }
                />
                <span>
                  <b>
                    {item.group ? `${item.group} › ` : ''}
                    {plainText(item.name)}
                  </b>
                  <del>{plainText(item.before) || '—'}</del>
                  <ins>{item.progress}</ins>
                </span>
              </label>
            )
          })}
        </fieldset>
      )}
      {draft && draft.updates.length === 0 && (
        <p className="muted">Agent 认为这次提交没有推进进度表里已有的事项。</p>
      )}
      <div className="bar">
        <button
          type="button"
          className="primary"
          disabled={busy || disabled || drafting || !line.trim()}
          onClick={() => run(write)}
        >
          {busy ? '正在写入…' : '写入日志并一起提交'}
        </button>
        {drafting ? (
          <button type="button" onClick={cancelDraft}>
            Agent 起草中…取消
          </button>
        ) : (
          <button type="button" disabled={busy || disabled} onClick={startDraft}>
            {draft ? '重新起草' : '让 Agent 起草'}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            cancelDraft()
            setSkipped(true)
          }}
        >
          本次跳过
        </button>
        <span className="muted">
          写进 {relative}，不写提交哈希{draft ? '；起草只是建议，写入前可改' : ''}
        </span>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
