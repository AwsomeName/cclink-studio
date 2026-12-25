import { useState } from 'react'
import type { DiaryPreviewInput, DiaryRepositoryPreview, GitTransferInput } from '@shared/git'
import {
  IconArrowLeft,
  IconArrowRight,
  IconCloudDownload,
  IconLock,
  IconHome,
  IconClock,
  IconFolder,
} from '../../components/common/Icons'
import { useAppPageStore } from '../../stores/app-page-store'
import {
  defaultDiarySyncChoice,
  diarySyncChoiceReady,
  resolveDiarySyncUrl,
  useDiaryGitHubAccount,
} from './DiarySyncChoice'
import { ipcMessage } from './DiaryImport'
import { syncLocation } from './diary-sync-state'
import {
  clearDiaryRepositoryDraft,
  getDiaryRepositoryDraft,
  patchDiaryRepositoryDraft,
} from './diary-repository-draft-store'
import './diary-entry.css'

export function temporaryAuth(value: string) {
  const credential = value.trim()
  return !credential
    ? {}
    : credential.startsWith('/')
      ? { sshKeyPath: credential }
      : { token: credential }
}
export type DiaryConnection = DiaryPreviewInput & Required<Pick<GitTransferInput, 'diaryPreview'>>
type Mode = 'create' | 'url'
export function DiaryConnectionChoices({ choose }: { choose: (mode: Mode) => void }) {
  return (
    <div className="de-grid">
      <button className="de-option" onClick={() => choose('create')}>
        <IconLock size={18} />
        <b>新建私有仓库</b>
        <span>将本机内容同步到你自己的 GitHub 私有仓库。</span>
        <em>
          设置新仓库 <IconArrowRight />
        </em>
      </button>
      <button className="de-option" onClick={() => choose('url')}>
        <IconCloudDownload size={18} />
        <b>连接已有仓库</b>
        <span>先预览其他设备上的内容，再开启双向同步。</span>
        <em>
          输入仓库地址 <IconArrowRight />
        </em>
      </button>
    </div>
  )
}

export function DiaryLocalSummary() {
  return (
    <>
      <p>在多台设备上继续写日记、查看计划。</p>
      <div className="de-box">
        <div className="de-line">
          <strong>当前仅保存在本机</strong>
          <small>未开启</small>
        </div>
        <p>现在就可以离线写日记，确认连接后才会上传。</p>
        <div className="de-scope">
          同步范围{' '}
          <span>
            <IconFolder />
            日记和计划
          </span>
          <span>
            <IconClock />
            共享定时任务
          </span>
          <span>
            <IconHome />
            空间设置
          </span>
        </div>
      </div>
    </>
  )
}

interface Props {
  mode: Mode
  draftScope?: string
  current?: string
  restore?: boolean
  disabled?: boolean
  back: () => void
  beforeSettings?: () => void
  onBusy?: (value: boolean) => void
  connect: (input: DiaryConnection) => Promise<void>
}
export function DiaryRepositoryForm({
  mode,
  draftScope,
  current,
  restore,
  disabled,
  back,
  beforeSettings,
  connect,
  onBusy,
}: Props) {
  const account = useDiaryGitHubAccount()
  const [name, setNameState] = useState(
    () => getDiaryRepositoryDraft(draftScope)?.name ?? defaultDiarySyncChoice.name,
  )
  const [address, setAddressState] = useState(
    () => getDiaryRepositoryDraft(draftScope)?.address ?? '',
  )
  const setName = (nextName: string) => {
    setNameState(nextName)
    patchDiaryRepositoryDraft(draftScope, { mode, name: nextName })
  }
  const setAddress = (nextAddress: string) => {
    setAddressState(nextAddress)
    patchDiaryRepositoryDraft(draftScope, { mode, address: nextAddress })
  }
  const [credential, setCredential] = useState('')
  const [preview, setPreview] = useState<DiaryRepositoryPreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState('')
  const create = mode === 'create' && !created
  const url = address.trim()
  const blocked = busy || disabled
  const choice = { ...defaultDiarySyncChoice, mode, name, url }
  const ready = diarySyncChoiceReady(choice) && (!create || account?.token)
  const edit = () => {
    setPreview(undefined)
    setError('')
  }
  const settings = () => {
    beforeSettings?.()
    useAppPageStore.getState().openSettings('connections:github')
  }
  const run = async () => {
    if (blocked || (!created && !ready)) return
    setError('')
    setBusy(true)
    onBusy?.(true)
    try {
      if (create) {
        if (!account?.token) throw Error('请先连接 GitHub 账号')
        const target = await resolveDiarySyncUrl(choice, account.username)
        if (!target) throw Error('未能获取新仓库地址')
        setCreated(target)
        setAddress(target)
        const empty = await window.cclinkStudio.git.previewDiaryRepository({ url: target })
        if (empty.target) throw Error('新仓库已有内容，请重新检查仓库。')
        await connect({ url: target, diaryPreview: { ref: empty.ref, target: '' } })
        clearDiaryRepositoryDraft(draftScope)
      } else {
        if (!syncLocation(url).address) throw Error('请输入不含凭证的 HTTPS 或 SSH 仓库地址。')
        if (url === current) throw Error('请填写不同的仓库地址。')
        const input = { url, ...temporaryAuth(credential) }
        if (!preview) {
          const result = await window.cclinkStudio.git.previewDiaryRepository(input)
          if (restore && !result.target)
            throw Error('这是空仓库，没有可以恢复的内容。请换一个仓库，或返回并直接进入我的空间。')
          setPreview(result)
        } else {
          const { ref, target } = preview
          await connect({ ...input, diaryPreview: { ref, target } })
          clearDiaryRepositoryDraft(draftScope)
        }
      }
    } catch (e) {
      setPreview(undefined)
      setError(ipcMessage(e))
    } finally {
      setBusy(false)
      onBusy?.(false)
    }
  }
  const openSettings = (
    <button type="button" className="de-link" disabled={blocked} onClick={settings}>
      去 GitHub 设置
    </button>
  )
  return (
    <div className="de-form">
      <button
        className="de-link"
        disabled={blocked}
        onClick={() => {
          clearDiaryRepositoryDraft(draftScope)
          back()
        }}
      >
        <IconArrowLeft /> {restore ? '返回欢迎页' : '返回同步'}
      </button>
      <h3>
        {create
          ? '新建私有仓库'
          : restore
            ? '从已有仓库恢复'
            : current
              ? '更换仓库'
              : '连接已有仓库'}
      </h3>
      {current && (
        <p>当前仓库 · {syncLocation(current).address}。成功切换后，原仓库保留已有内容。</p>
      )}
      {created && <p role="status">私有仓库已创建。请检查地址后重试同步，无需再次建库。</p>}
      {create ? (
        <div className="de-box">
          <div className="de-line">
            <b>GitHub 账号</b>
            {!account ? (
              '正在读取…'
            ) : account.token ? (
              <span>
                @{account.username}　{openSettings}
              </span>
            ) : (
              openSettings
            )}
          </div>
          {!account?.token && <p>在设置中保存 GitHub 账号和 Token 后，回到这里继续。</p>}
          <label>
            私有仓库名称
            <input
              aria-label="GitHub 仓库名"
              maxLength={100}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                edit()
              }}
              disabled={blocked}
            />
          </label>
          {account?.token && (
            <p>
              github.com/{account.username}/{name.trim()}
            </p>
          )}
          {!diarySyncChoiceReady(choice) && (
            <p role="alert">仓库名可用字母、数字、点、短横线和下划线，不能是「.」或「..」。</p>
          )}
          <p className="de-info">
            确认后将新建私有仓库并上传日记、计划、共享定时任务和空间设置。同名仓库不会被自动使用。
          </p>
        </div>
      ) : (
        <>
          <p>先检查仓库内容，确认后再开启双向同步。检查期间不会上传或修改文件。</p>
          <div className="de-box">
            <label>
              仓库地址
              <input
                aria-label="Git 项目地址"
                disabled={blocked}
                value={address}
                placeholder="https://github.com/用户名/仓库名.git"
                autoComplete="off"
                onChange={(e) => {
                  setAddress(e.target.value)
                  setCredential('')
                  edit()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !preview) void run()
                }}
              />
            </label>
            {(!url || syncLocation(url).service === 'GitHub') && (
              <div className="de-line">
                <span>
                  {account?.token ? 'GitHub · @' + account.username : '私有仓库需要访问权限'}
                </span>
                {openSettings}
              </div>
            )}
            <details open={!!credential || /^(git@|ssh:)/.test(url) || !!error}>
              <summary>仅本次使用其他凭证</summary>
              <label>
                HTTPS Token 或 SSH 私钥路径
                <input
                  type="password"
                  autoComplete="off"
                  disabled={blocked}
                  value={credential}
                  onChange={(e) => {
                    setCredential(e.target.value)
                    edit()
                  }}
                />
              </label>
            </details>
          </div>
          {preview && (
            <div className="de-box" role="status">
              <div className="de-line">
                <strong>{preview.repository || syncLocation(url).name}</strong>
                <span>
                  {preview.repository ? '私有 · ' : ''}
                  {preview.ref.slice(11)}
                </span>
              </div>
              <p>
                {preview.target
                  ? preview.fileCount + ' 个文件 · ' + preview.diaryCount + ' 篇日记'
                  : '空仓库'}
              </p>
              {preview.examples.map((entry, i) => (
                <div className="de-example" key={i}>
                  {entry}
                </div>
              ))}
              {!preview.repository && <p>未验证仓库私有性，请确认只有你信任的人能访问。</p>}
              <p className="de-info">
                确认后接收仓库内容，并上传本机日记、计划、共享定时任务和空间设置。内容冲突时暂停，等待你处理。
              </p>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="de-actions">
        <button disabled={blocked} onClick={back}>
          取消
        </button>
        <button
          className="primary"
          disabled={blocked || (!create ? !url : !ready)}
          onClick={() => void run()}
        >
          {busy
            ? create
              ? '正在建库并同步…'
              : preview
                ? '正在同步…'
                : '正在检查…'
            : create
              ? '确认建库并同步'
              : preview
                ? current
                  ? '确认更换并同步'
                  : '确认连接并双向同步'
                : '检查仓库'}
        </button>
      </div>
    </div>
  )
}
