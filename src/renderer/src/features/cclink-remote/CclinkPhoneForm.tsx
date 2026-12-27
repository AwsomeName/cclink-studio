import { useEffect, useId, useRef, useState } from 'react'
import { useCclinkStore } from '../../stores/cclink-store'
import './cclink-account.css'

export function CclinkPhoneForm({
  remote = false,
  needsComponent = false,
  ensureRealtimeComponent,
  onSuccess,
  onSubmitting,
}: {
  remote?: boolean
  needsComponent?: boolean
  ensureRealtimeComponent?: () => Promise<boolean>
  onSuccess?: () => void
  onSubmitting?: (value: boolean) => void
}): React.ReactElement {
  const codeId = useId()
  const codeField = useRef<HTMLInputElement>(null)
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const busy = useCclinkStore((s) => s.loading)
  const sending = useCclinkStore((s) => s.sendingCode)
  const retryAt = useCclinkStore((s) => s.smsRetryAt)
  const [now, setNow] = useState(Date.now)
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000))
  const validPhone = /^1[3-9]\d{9}$/u.test(phone)
  const canSubmit = !busy && !sending && validPhone && /^\d{4,8}$/u.test(code)

  useEffect(() => {
    if (retryAt <= Date.now()) return
    setNow(Date.now())
    const timer = window.setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= retryAt) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [retryAt])

  async function send(): Promise<void> {
    setError('')
    setSent(false)
    const result = await useCclinkStore.getState().sendCode(phone)
    if (!result.success) {
      setError(result.error || '验证码发送失败')
      return
    }
    setSent(true)
    setCode('')
    codeField.current?.focus()
  }

  async function submit(): Promise<void> {
    if (!canSubmit) return
    setError('')
    setSent(false)
    onSubmitting?.(true)
    const success = await useCclinkStore
      .getState()
      .login(
        phone,
        code,
        remote ? undefined : 'account',
        remote && ensureRealtimeComponent ? { ensureRealtimeComponent } : undefined,
      )
    onSubmitting?.(false)
    if (success) onSuccess?.()
    else setError(useCclinkStore.getState().error || '登录失败，请重试')
  }

  return (
    <form
      className="cclink-phone-form"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <label>
        手机号
        <input
          type="tel"
          inputMode="numeric"
          placeholder="请输入 11 位手机号"
          value={phone}
          disabled={busy || sending}
          onChange={(event) => {
            setPhone(event.target.value.replace(/\D/gu, '').slice(0, 11))
            setCode('')
            setSent(false)
            setError('')
          }}
        />
      </label>
      <div>
        <label htmlFor={codeId}>短信验证码</label>
        <div className="cclink-sms-row">
          <input
            ref={codeField}
            id={codeId}
            inputMode="numeric"
            data-studio-credential=""
            placeholder="输入验证码"
            value={code}
            disabled={busy}
            onChange={(event) => {
              setCode(event.target.value.replace(/\D/gu, '').slice(0, 8))
              setError('')
            }}
          />
          <button
            type="button"
            disabled={!validPhone || busy || sending || seconds > 0}
            onClick={() => void send()}
          >
            {sending
              ? '发送中…'
              : seconds > 0
                ? `${seconds} 秒后重发`
                : retryAt
                  ? '重新发送'
                  : '获取验证码'}
          </button>
        </div>
      </div>
      <div className={error ? 'cclink-auth-error' : ''} role="status">
        {error || (sent && '验证码已发送，请查看短信')}
      </div>
      <button className="cclink-primary" type="submit" disabled={!canSubmit}>
        {busy
          ? '登录中…'
          : remote
            ? needsComponent
              ? '登录、下载组件并连接'
              : '登录并连接远程服务'
            : '登录 / 注册'}
      </button>
    </form>
  )
}
