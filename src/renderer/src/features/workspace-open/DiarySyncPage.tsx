import { CopyRepository, SyncRepositoryReview } from '../project-sync/SyncRepository'
import { useDiaryNavigation } from './personal-diary-navigation'
import { useState, useEffect } from 'react'
import type { GitTransferSnapshot } from '@shared/git'
import {
  IconCheck,
  IconRefresh,
  IconClock,
  IconFolder,
  IconCloud,
} from '../../components/common/Icons'
import { useTabStore } from '../../stores/tab-store'
import { SyncRecords } from '../project-sync/GitSyncSections'
import { diarySyncView, syncLocation, syncTime } from './diary-sync-state'
import { temporaryAuth } from './DiaryRepositoryForm'
import { DiarySyncLocation } from './DiarySyncLocation'
import {
  verifyDiaryLocation,
  syncDiarySpace,
  useDiaryState,
  useDiaryDirtyTab,
  refreshDiarySyncStatus,
} from './diary-sync-controller'
import './diary-sync.css'

function ConflictReview({ path, snapshot }: { path: string; snapshot: GitTransferSnapshot }) {
  const [paused, setPaused] = useState(false)
  const [pick, setPick] = useState('')
  const [note, setNote] = useState('')
  const [credential, setCredential] = useState('')
  const items = snapshot.diaryConflicts
  const auth = useDiaryState(path).authentication
  const incomplete =
    items?.some((item) => item.truncated) || (items && items.length !== snapshot.diaryConflictCount)
  if (paused)
    return (
      <div className="ds-form">
        <button className="primary" onClick={() => setPaused(false)}>
          继续处理
        </button>
      </div>
    )
  const feedback = pick === 'ai' ? note.trim() : pick
  const ssh = /^(ssh:|git@)/.test(snapshot.remoteUrl)
  return (
    <div className="ds-form">
      {items ? (
        items.map((item, i) => (
          <div key={i}>
            <b>{item.path}</b>
            <div className="ds-compare">
              {(['local', 'remote'] as const).map((side) => (
                <div key={side}>
                  <small>{side === 'local' ? '这台电脑' : '仓库'}</small>
                  <pre>
                    {item[side].length > 1600
                      ? item[side].slice(0, 1600) + '…'
                      : item[side] || '（空）'}
                  </pre>
                  {item[side].length > 1600 && (
                    <details>
                      <summary>展开查看{item.truncated ? '更多内容' : '完整内容'}</summary>
                      <pre>{item[side]}</pre>
                    </details>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))
      ) : (
        <>
          <pre>{snapshot.conflict}</pre>
          <button onClick={() => void syncDiarySpace(path, true)}>重新读取差异</button>
        </>
      )}
      {incomplete && (
        <p role="alert">
          差异过多，当前只显示部分内容。请先在本机和仓库核对原文件，再重新读取差异。
        </p>
      )}
      {items && !incomplete && (
        <>
          {['采用这台电脑的写法', '采用另一份的写法', 'ai'].map((v, i) => (
            <label key={v}>
              <input
                type="radio"
                name="diary-version"
                checked={pick === v}
                onChange={() => setPick(v)}
              />
              {['全部采用这台电脑的写法', '全部采用仓库的写法', '告诉 AI 如何选择'][i]}
            </label>
          ))}
          {pick === 'ai' && (
            <>
              <textarea
                aria-label="给 AI 的说明"
                maxLength={2000}
                placeholder="例如，保留下午 3 点的安排"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <p>确认后将发送差异和说明给 AI，为每处差异选择一个版本。</p>
            </>
          )}
          {(ssh || auth) && (
            <details open>
              <summary>仅本次使用其他凭证</summary>
              <label>
                {ssh ? '本次 SSH 私钥路径' : '本次 HTTPS Token'}
                <input
                  type="password"
                  autoComplete="off"
                  value={credential}
                  onChange={(e) => setCredential(e.target.value)}
                />
              </label>
            </details>
          )}
        </>
      )}
      <div className="ds-actions">
        <button onClick={() => setPaused(true)}>稍后处理</button>
        {items && !incomplete ? (
          <button
            className="primary"
            disabled={!feedback || (ssh && !credential)}
            onClick={() => {
              void syncDiarySpace(path, true, { feedback, ...temporaryAuth(credential) })
              setCredential('')
            }}
          >
            {pick === 'ai' ? '交给 AI 选择并同步' : '确认并同步'}
          </button>
        ) : (
          incomplete && (
            <button onClick={() => void syncDiarySpace(path, true, { feedback: undefined })}>
              重新读取差异
            </button>
          )
        )}
      </div>
    </div>
  )
}

export function DiarySyncPage({ path }: { path: string }) {
  return <SyncContent path={path} key={path} />
}
function SyncContent({ path }: { path: string }) {
  const back = useDiaryNavigation((s) => s.syncReturn)
  const previous = useTabStore((s) =>
    back?.path === path ? s.tabs.find((t) => t.id === back.id) : undefined,
  )
  const state = useDiaryState(path)
  const dirty = useDiaryDirtyTab(path)
  const [scope, setScope] = useState(false)
  const [manage, setManage] = useState(false)
  const [credential, setCredential] = useState('')
  const status = state.status,
    snap = status?.snapshot
  const repo = snap?.remoteUrl ? syncLocation(snap.remoteUrl) : undefined
  const view = diarySyncView(state, !!dirty)
  const { kind } = view
  const paused = ['auth', 'conflict', 'verify', 'origin'].includes(kind)
  const retry = () => {
    void syncDiarySpace(path, true, {
      ...(snap?.pendingRemoteUrl ? { url: snap.pendingRemoteUrl } : {}),
      ...(kind === 'auth' || kind === 'verify' ? temporaryAuth(credential) : {}),
    })
    setCredential('')
  }
  useEffect(() => {
    void refreshDiarySyncStatus(path)
  }, [path])
  useEffect(() => {
    if (snap?.pendingRemoteUrl || !snap?.remoteUrl) setManage(false)
  }, [snap?.pendingRemoteUrl, snap?.remoteUrl])
  const act = () => {
    if (kind === 'read') void refreshDiarySyncStatus(path)
    else if (kind === 'dirty' && dirty) useTabStore.getState().activateTab(dirty.id)
    else if (kind === 'auth')
      useTabStore.getState().openTab({
        type: 'settings',
        title: '设置',
        icon: '⚙️',
        settingsSection: 'connections:github',
      })
    else retry()
  }
  if (
    kind === 'setup' ||
    (kind === 'busy' && status && !status.configured && !snap?.pendingRemoteUrl)
  )
    return <DiarySyncLocation path={path} />
  const direct = kind === 'auth' && repo?.service !== 'GitHub'
  return (
    <section className="ds-page" aria-label="我的空间同步">
      {previous && (
        <button
          className="ds-link"
          title={previous.title}
          onClick={() => useTabStore.getState().activateTab(previous.id)}
        >
          ← 返回{previous.type === 'terminal' ? '终端' : previous.title}
        </button>
      )}
      <div className="ds-panel" data-tone={view.tone}>
        <div className="ds-hero">
          <div aria-hidden="true" className="ds-seal">
            {kind === 'ok' ? (
              <IconCheck size={22} />
            ) : view.tone === 'warn' ? (
              '!'
            ) : kind === 'pending' ? (
              <IconClock size={25} />
            ) : (
              <IconRefresh size={22} />
            )}
          </div>
          <div role="status" className="ds-intro">
            <h3>
              {direct ? '需要本次认证' : kind === 'auth' ? '需要更新 GitHub 账号' : view.title}
            </h3>
            <p>{view.detail}</p>
            {kind === 'verify' && snap?.pendingRemoteUrl && (
              <p>新仓库　{syncLocation(snap.pendingRemoteUrl).address}</p>
            )}
            {kind === 'conflict' && state.error && <p role="alert">{state.error}</p>}
            {status?.lastSuccessAt && !['ok', 'loading', 'read', 'busy'].includes(kind) && (
              <small>
                上次成功　{syncTime(status.lastSuccessAt)}
                {status.pendingFiles > 0 && kind !== 'pending'
                  ? ' · 待上传 ' + status.pendingFiles + ' 项'
                  : ''}
              </small>
            )}
          </div>
          {view.action && !direct && (
            <button className="primary" onClick={act}>
              {['ok', 'pending', 'failed'].includes(kind) && <IconRefresh size={15} />}
              {view.action}
            </button>
          )}
        </div>
        {kind === 'origin' && status?.originIssue && snap && (
          <>
            <SyncRepositoryReview
              key={JSON.stringify([snap.remoteUrl, status.originIssue])}
              issue={status.originIssue}
              previous={snap.remoteUrl}
              personal
              blocked={!!status.pendingFiles || !!snap.conflict}
              busy={!!dirty || !!state.busy}
              onRefresh={() => void refreshDiarySyncStatus(path)}
              onConfirm={async (decision) => {
                await syncDiarySpace(path, true, decision)
              }}
            />
            {(dirty || state.error) && <p role="alert">{dirty ? '请先保存编辑。' : state.error}</p>}
          </>
        )}
        {kind === 'conflict' && snap && (
          <ConflictReview path={path} key={snap.head + snap.target} snapshot={snap} />
        )}
        {(kind === 'auth' || kind === 'verify') && (
          <div className="ds-form">
            <details open={direct || kind === 'verify'}>
              <summary>仅本次使用其他凭证</summary>
              <label>
                HTTPS Token 或 SSH 私钥路径
                <input
                  type="password"
                  autoComplete="off"
                  value={credential}
                  onChange={(e) => setCredential(e.target.value)}
                />
              </label>
              {kind === 'auth' && (
                <button disabled={!credential.trim()} onClick={retry}>
                  使用本次凭证同步
                </button>
              )}
            </details>
          </div>
        )}
        {status?.configured && kind !== 'read' && (
          <div className="ds-schedule">
            <IconClock size={15} />
            {paused
              ? '暂停期间不会自动收发，仍可在本机编辑。'
              : '进入空间或回到前台时自动同步，保持在前台时每个整点再同步。退出时尝试上传。'}
          </div>
        )}
      </div>
      {status?.recoveredAt && Date.now() - Date.parse(status.recoveredAt) < 86400000 && (
        <p>已在 {syncTime(status.recoveredAt)} 清理中断的同步，收发结果见当前状态。</p>
      )}
      {repo && !status?.originIssue && !snap?.pendingRemoteUrl && (
        <div className="ds-row">
          <IconCloud size={17} />
          <b>同步位置</b>
          <span>
            {repo.service}　{repo.name}
          </span>
          <div className="ds-repo-actions">
            <CopyRepository
              key={repo.address}
              address={repo.address}
              verify={() => verifyDiaryLocation(path, repo.address)}
            />
            <button
              className="ds-link"
              onClick={() => setManage(true)}
              disabled={state.busy || !!snap?.pendingRemoteUrl}
            >
              管理
            </button>
          </div>
        </div>
      )}
      <div className="ds-row">
        <IconFolder size={17} />
        <b>同步范围</b>
        <span>日记、计划、共享定时任务和空间设置</span>
        <button className="ds-link" aria-expanded={scope} onClick={() => setScope(!scope)}>
          {scope ? '收起' : '查看详情'}
        </button>
      </div>
      {scope && (
        <div className="ds-scope">
          <b>参与双向同步</b>
          <p>
            {status?.directories
              ? '日记目录「' +
                status.directories.diary +
                '」、计划目录「' +
                status.directories.plan +
                '」'
              : '日记和计划目录'}
            、共享任务说明与定义、空间设置。写进日记的饮食和心情记录也会随日记同步。
          </p>
          <b>默认不随空间同步</b>
          <p>根目录下单独的财务、健康、饮食和心理手记，本机定时任务、登录凭证及工作台现场。</p>
        </div>
      )}
      {manage && !snap?.pendingRemoteUrl && (
        <DiarySyncLocation path={path} close={() => setManage(false)} />
      )}
      {status?.configured && (
        <SyncRecords
          path={path}
          revision={String(state.revision)}
          diary={{ repository: snap?.repository }}
        />
      )}
    </section>
  )
}
