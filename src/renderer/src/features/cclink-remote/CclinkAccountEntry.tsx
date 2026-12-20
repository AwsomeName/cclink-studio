import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconChevronDown, IconClose, IconUser } from '../../components/common/Icons'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { CclinkPhoneForm } from './CclinkPhoneForm'

function accountAvatarUrl(value?: string): string | null {
  if (!value || !URL.canParse(value)) return null
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
  return url.href
}

function AccountAvatar({ src }: { src: string | null }): React.ReactElement {
  const [loaded, setLoaded] = useState(false)
  return (
    <span
      className="cclink-account-avatar"
      role="img"
      aria-label={loaded ? '账号头像' : '默认头像'}
    >
      {!loaded && 'CC'}
      {src && (
        <img
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          draggable={false}
          hidden={!loaded}
          onLoad={() => setLoaded(true)}
          onError={() => setLoaded(false)}
        />
      )}
    </span>
  )
}

export function CclinkAccountEntry(): React.ReactElement {
  const [open, setOpen] = useState(false)
  const session = useCclinkStore((s) => s.session)
  const initialized = useCclinkStore((s) => s.initialized)
  const suffix = session.user?.phone?.match(/\d{4}$/u)?.[0]
  const src = accountAvatarUrl(session.user?.avatarUrl)
  const avatar = session.loggedIn ? (
    <AccountAvatar key={JSON.stringify([session.user?.id, src])} src={src} />
  ) : null
  const label = session.loggedIn
    ? `CCLink · ${suffix || '已登录'}`
    : session.offline
      ? 'CCLink · 离线'
      : initialized
        ? 'CCLink 登录 / 注册'
        : 'CCLink …'

  useEffect(() => {
    void useCclinkStore.getState().initialize()
  }, [])

  return (
    <>
      <button
        type="button"
        className="cclink-account-trigger"
        data-signed={session.loggedIn || !!session.offline}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={session.loggedIn ? `CCLink 账号菜单${suffix ? '，尾号 ' + suffix : ''}` : label}
        title={label}
        onClick={() => setOpen(true)}
      >
        {avatar ?? <IconUser size={15} />}
        <span className="cclink-account-label">
          {session.loggedIn && suffix ? (
            <>
              CCLink <span className="cclink-account-suffix">· {suffix}</span>
            </>
          ) : (
            label
          )}
        </span>
        {session.loggedIn && <IconChevronDown size={12} />}
      </button>
      {open && <AccountDialog avatar={avatar} close={() => setOpen(false)} />}
    </>
  )
}

function AccountDialog({
  avatar,
  close,
}: {
  avatar: React.ReactElement | null
  close: () => void
}): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  const [confirm, setConfirm] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const session = useCclinkStore((s) => s.session)
  const service = useCclinkStore((s) => s.service)
  const initialized = useCclinkStore((s) => s.initialized)
  const loading = useCclinkStore((s) => s.loading)
  const menu = session.loggedIn && !confirm
  const suffix = session.user?.phone?.match(/\d{4}$/u)?.[0]
  const dismiss = () => {
    if (!submitting) close()
  }

  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, dismiss)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector('input')?.focus()
    return () => el.close()
  }, [])

  async function logout(): Promise<void> {
    setSubmitting(true)
    try {
      await useCclinkStore.getState().logout()
      close()
    } catch {
      setError('退出失败，请重试')
      setSubmitting(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="cclink-account-dialog"
      data-menu={menu}
      aria-labelledby="cclink-account-title"
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
      onClick={(event) => {
        if (event.target === dialog.current) dismiss()
      }}
    >
      <section>
        <button
          className="cclink-account-close"
          type="button"
          aria-label="关闭"
          disabled={submitting}
          onClick={dismiss}
        >
          <IconClose size={16} />
        </button>
        {menu ? (
          <div className="cclink-account-heading">
            {avatar}
            <div>
              <h2 id="cclink-account-title">CCLink 账号</h2>
              <p>{suffix ? `手机号尾号 ${suffix}` : '已登录'} · 这台 Mac</p>
            </div>
          </div>
        ) : (
          <h2 id="cclink-account-title">
            {confirm
              ? '退出本机账号？'
              : session.offline
                ? '暂时无法连接 CCLink'
                : '登录或注册 CCLink'}
          </h2>
        )}
        {confirm ? (
          <>
            <p>
              将退出这台 Mac 上的 Studio 账号并断开当前 CCLink
              远程连接。请先保存远程工作。本机文件、独立的 Git 同步和其他设备的登录不受影响。
            </p>
            {error && (
              <div role="alert" className="cclink-auth-error">
                {error}
              </div>
            )}
            <button
              type="button"
              className="cclink-primary"
              disabled={submitting}
              onClick={() => void logout()}
            >
              确认退出本机
            </button>
            <button type="button" disabled={submitting} onClick={dismiss}>
              取消
            </button>
          </>
        ) : menu ? (
          <>
            <button
              type="button"
              onClick={() => {
                close()
                useAppPageStore.getState().openSettings('remote-devices')
              }}
            >
              远程设备与主机
            </button>
            <button type="button" onClick={() => setConfirm(true)}>
              退出本机账号
            </button>
          </>
        ) : !initialized ? (
          <p>正在检查登录状态…</p>
        ) : !service?.configured || session.offline ? (
          <>
            <p>{service?.message || '请检查网络后重试。你可以继续在本机工作。'}</p>
            {service?.configured !== false && (
              <button
                type="button"
                className="cclink-primary"
                disabled={loading}
                onClick={() => void useCclinkStore.getState().initialize(true)}
              >
                {loading ? '正在重试…' : '重试'}
              </button>
            )}
            {session.offline && (
              <button type="button" disabled={loading} onClick={() => setConfirm(true)}>
                退出本机账号
              </button>
            )}
            <button type="button" onClick={dismiss}>
              继续在本机使用
            </button>
          </>
        ) : (
          <>
            <p>首次验证手机号会注册账号。已有账号可直接登录。</p>
            <CclinkPhoneForm onSuccess={close} onSubmitting={setSubmitting} />
            <button type="button" disabled={submitting} onClick={dismiss}>
              暂不登录，继续在本机使用
            </button>
          </>
        )}
      </section>
    </dialog>
  )
}
