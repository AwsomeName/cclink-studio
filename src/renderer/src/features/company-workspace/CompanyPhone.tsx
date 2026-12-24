import { useCallback, useEffect, useRef, useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import type { PhysicalDevice } from '@shared/ipc/android'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import { useAndroidStore } from '../../stores/android-store'
import { useTabStore } from '../../stores/tab-store'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import type { CompanyWebAccountRow } from './use-company-sources'
import {
  bindingsForAccount,
  buildPhoneDeliveryAffairInput,
  defaultSerial,
  findPhoneDelivery,
  loadBindings,
  PHONE_STAGE_LABEL,
  phoneDeliveryStage,
  phoneMaterialsFromInspect,
  removeBinding,
  saveBindings,
  upsertBinding,
  type PhoneAccountBinding,
} from './company-phone-model'
import './company-phone.css'

function message(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message : fallback
}

function fileName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

async function assertDeviceOnline(serial: string): Promise<void> {
  const devices = await window.cclinkStudio.android.listPhysicalDevices()
  if (!devices.some((d) => d.serial === serial && d.state === 'device' && !d.isEmulator))
    throw new Error(`手机 ${serial} 未在线或未授权，请到手机管理中连接`)
}

async function openPhone(serial: string, workspaceRef: LocalWorkspaceRef): Promise<void> {
  const intent = captureWorkbenchIntent(workspaceRef)
  await assertDeviceOnline(serial)
  intent.assertCurrent()
  const connection = await window.cclinkStudio.android.connectPhysical(serial)
  const diagnostics = await window.cclinkStudio.android.getDiagnostics()
  if (
    !connection.success ||
    connection.serial !== serial ||
    diagnostics.activeSerial !== serial ||
    diagnostics.boundSerial !== serial
  )
    throw Error('当前真机与所选设备不一致，请重新连接')
  const android = useAndroidStore.getState()
  android.setDeviceInfo(connection.deviceInfo)
  android.setDeviceMode('physical')
  intent.assertCurrent()
  useTabStore.getState().openTab({
    type: 'android',
    title: '手机 · ' + connection.deviceInfo.model,
    icon: '📱',
    workspaceRef,
  })
}

/** 物理机列表（复用现有 PhysicalDeviceManager，只列自有真机）。 */
function usePhysicalDevices(): {
  devices: PhysicalDevice[]
  error: string | null
  refresh(): Promise<void>
} {
  const devices = useAndroidStore((s) => s.physicalDevices)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true)
  const refresh = useCallback(async () => {
    try {
      const list = await window.cclinkStudio.android.listPhysicalDevices()
      if (!live.current) return
      useAndroidStore.getState().setPhysicalDevices(list.filter((item) => !item.isEmulator))
      setError(null)
    } catch (reason) {
      if (live.current) setError(message(reason, 'ADB 不可用'))
    }
  }, [])
  useEffect(() => {
    live.current = true
    void refresh()
    return () => {
      live.current = false
    }
  }, [refresh])
  return { devices, error, refresh }
}

function useBindings(ref: LocalWorkspaceRef) {
  const [bindings, setBindings] = useState<PhoneAccountBinding[]>(() => loadBindings(ref))
  useEffect(() => setBindings(loadBindings(ref)), [ref.path])
  const update = useCallback(
    (next: PhoneAccountBinding[]) => {
      saveBindings(ref, next)
      setBindings(next)
    },
    [ref.path],
  )
  return [bindings, update] as const
}

export function CompanyPhone({
  workspaceRef,
  accounts,
}: {
  workspaceRef: LocalWorkspaceRef
  accounts: CompanyWebAccountRow[]
}): React.JSX.Element {
  const { devices, error, refresh } = usePhysicalDevices()
  const [bindings, setBindings] = useBindings(workspaceRef)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [draft, setDraft] = useState({ serial: '', accountId: '', appName: '' })

  const connect = async (serial: string): Promise<void> => {
    setBusy(serial)
    try {
      await openPhone(serial, workspaceRef)
      setNotice(`已连接 ${serial}`)
    } catch (reason) {
      setNotice(message(reason, '连接失败'))
    } finally {
      setBusy(null)
      void refresh()
    }
  }

  const addBinding = (): void => {
    if (!draft.serial || !draft.accountId || !draft.appName.trim()) return
    const device = devices.find((item) => item.serial === draft.serial)
    if (
      !device ||
      device.state !== 'device' ||
      !accounts.some((row) => row.account.id === draft.accountId)
    )
      return setNotice('请先确认手机在线并选择有效账号')
    const next = upsertBinding(bindings, { ...draft, deviceLabel: device.model ?? draft.serial })
    setBindings(next)
    setDraft({ serial: '', accountId: '', appName: '' })
  }

  const accountName = (id: string): string =>
    accounts.find((row) => row.account.id === id)?.account.label ?? '已移除的账号'

  return (
    <section className="company-phone" aria-label="Android 手机">
      <header className="company-phone__header">
        <h3>自有 Android 手机</h3>
        <button type="button" onClick={() => void refresh()}>
          重新扫描
        </button>
      </header>
      <p className="company-phone__hint">
        只支持本人 USB 或 Wi-Fi ADB 真机。App 内登录由你在手机上完成，这里只记录 App
        当前对应哪个全局账号。
      </p>
      {error ? <p className="company-phone__error">{error}</p> : null}
      {notice ? <p className="company-phone__notice">{notice}</p> : null}
      <ul className="company-phone__devices">
        {devices.length === 0 ? <li>未发现真机。请用 USB 连接并在手机上允许调试。</li> : null}
        {devices.map((device) => (
          <li key={device.serial}>
            <span>{device.model ? device.model + ' · ' + device.serial : device.serial}</span>
            <span className={`company-phone__state is-${device.state}`}>
              {device.state === 'device'
                ? '在线'
                : device.state === 'unauthorized'
                  ? '待手机授权'
                  : '离线'}
            </span>
            <button
              type="button"
              disabled={device.state !== 'device' || !!busy}
              onClick={() => void connect(device.serial)}
            >
              连接并投屏
            </button>
          </li>
        ))}
      </ul>
      <h4>App 与账号绑定</h4>
      <ul className="company-phone__bindings">
        {bindings.length === 0 ? <li>尚未绑定。</li> : null}
        {bindings.map((item) => (
          <li key={`${item.serial}:${item.accountId}`}>
            <span>{item.deviceLabel ?? item.serial}</span>
            <span>{item.appName}</span>
            <span>{accountName(item.accountId)}</span>
            <button
              type="button"
              onClick={() => setBindings(removeBinding(bindings, item.serial, item.accountId))}
            >
              解除
            </button>
          </li>
        ))}
      </ul>
      <div className="company-phone__form">
        <select
          aria-label="设备"
          value={draft.serial}
          onChange={(e) => setDraft({ ...draft, serial: e.target.value })}
        >
          <option value="">选择设备</option>
          {devices.map((device) => (
            <option key={device.serial} value={device.serial}>
              {device.model ? device.model + ' · ' + device.serial : device.serial}
            </option>
          ))}
        </select>
        <input
          aria-label="App 名称"
          placeholder="App，例如 小红书"
          maxLength={64}
          value={draft.appName}
          onChange={(e) => setDraft({ ...draft, appName: e.target.value })}
        />
        <select
          aria-label="账号"
          value={draft.accountId}
          onChange={(e) => setDraft({ ...draft, accountId: e.target.value })}
        >
          <option value="">选择全局账号</option>
          {accounts.map((row) => (
            <option key={row.account.id} value={row.account.id}>
              {row.website.name} · {row.account.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={addBinding}
          disabled={!draft.serial || !draft.accountId || !draft.appName.trim()}
        >
          保存绑定
        </button>
      </div>
    </section>
  )
}

interface PhoneMaterials {
  markdownPath: string
  imagePaths: string[]
  blockers: string[]
}

export function CompanyPhoneDelivery({
  workspaceRef,
  account,
  markdownPath,
  onManage,
}: {
  workspaceRef: LocalWorkspaceRef
  account: CompanyWebAccountRow
  markdownPath: string
  onManage: () => void
}): React.JSX.Element {
  const accountId = account.account.id
  const accountName = account.account.label
  const [bindings] = useBindings(workspaceRef)
  const options = bindingsForAccount(bindings, accountId)
  const optionKey = options.map((item) => item.serial).join('|')
  const [serial, setSerial] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [affair, setAffair] = useState<WebAffair | null>(null)
  const [materials, setMaterials] = useState<PhoneMaterials | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [credential, setCredential] = useState('')
  // 异步防切换：上下文变化即递增，旧请求结果一律丢弃。
  const generation = useRef(0)
  const contextKey = `${workspaceRef.path}\n${accountId}\n${markdownPath}`

  const loadAffair = useCallback(
    async (token: number) => {
      try {
        const result = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
        if (token !== generation.current) return
        if (!result.success) throw new Error(result.error.message)
        setAffair(findPhoneDelivery(result.data.affairs, accountId, markdownPath))
      } catch (reason) {
        if (token === generation.current) setError(message(reason, '投递记录暂不可用'))
      }
    },
    [contextKey],
  )

  const loadMaterials = useCallback(
    async (token: number) => {
      try {
        const result = await window.cclinkStudio.articlePublishing.inspectSource({
          workspaceRef,
          markdownPath,
        })
        if (token !== generation.current) return
        if (!result.success) throw new Error(result.error.message)
        setMaterials(phoneMaterialsFromInspect(result.data))
      } catch (reason) {
        if (token === generation.current) {
          setMaterials(null)
          setError(message(reason, '无法读取定稿'))
        }
      }
    },
    [contextKey],
  )

  useEffect(() => {
    generation.current += 1
    const token = generation.current
    setAffair(null)
    setMaterials(null)
    setConfirmed(false)
    setBusy(false)
    setError(null)
    setCredential('')
    void loadAffair(token)
    void loadMaterials(token)
    const off = window.cclinkStudio.webAffairs.onChanged(() => void loadAffair(generation.current))
    return () => {
      generation.current++
      off()
    }
  }, [loadAffair, loadMaterials])

  // 绑定变化：多设备不默认，所选设备消失则清空并撤销确认。
  useEffect(() => {
    setSerial((current) =>
      options.some((item) => item.serial === current) ? current : defaultSerial(options),
    )
    setConfirmed(false)
  }, [optionKey, contextKey])

  const binding = options.find((item) => item.serial === serial) ?? null
  const stage = affair ? phoneDeliveryStage(affair) : null
  const blocked = !materials || materials.blockers.length > 0

  const run = async (task: (token: number) => Promise<void>): Promise<void> => {
    const token = generation.current
    setBusy(true)
    setError(null)
    try {
      await task(token)
    } catch (reason) {
      if (token === generation.current) setError(message(reason, '操作失败'))
    } finally {
      if (token === generation.current) {
        setBusy(false)
        void loadAffair(token)
      }
    }
  }

  const updateNode = async (
    current: WebAffair,
    index: number,
    resultNote: string,
  ): Promise<void> => {
    const target = current.flow.nodes[index]
    if (!target) throw new Error('事务步骤缺失')
    const result = await window.cclinkStudio.webAffairs.updateNode({
      workspaceRef,
      affairId: current.id,
      nodeId: target.id,
      status: 'completed',
      resultNote,
    })
    if (!result.success) throw new Error(result.error.message)
  }

  /** 传送只发往事务登记的原始设备；首节点由主进程在传送成功后更新。 */
  const transfer = async (current: WebAffair, token: number): Promise<void> => {
    const original = current.phoneDelivery?.serial
    if (!original) throw new Error('该事务未登记手机设备')
    if (!loadBindings(workspaceRef).some((b) => b.serial === original && b.accountId === accountId))
      throw Error('请先恢复原设备与账号的绑定')
    await assertDeviceOnline(original)
    if (token !== generation.current) return
    try {
      await window.cclinkStudio.android.pushPhoneDelivery({
        workspacePath: workspaceRef.path,
        affairId: current.id,
        serial: original,
      })
    } catch (reason) {
      throw new Error(
        `传送到 ${original} 失败：${message(reason, '未知错误')}。可在原设备在线后重试。`,
      )
    }
  }

  const start = () =>
    run(async (token) => {
      if (!binding || !confirmed || !materials || materials.blockers.length > 0)
        throw new Error('请先核对定稿、设备与账号并确认')
      const target = binding
      const picked = materials
      await assertDeviceOnline(target.serial)
      if (token !== generation.current) return
      const created = await window.cclinkStudio.webAffairs.createAffair(
        buildPhoneDeliveryAffairInput({
          workspaceRef,
          accountId,
          accountLabel: accountName,
          principalId: account.account.principalId,
          markdownPath: picked.markdownPath,
          imagePaths: picked.imagePaths,
          binding: target,
        }),
      )
      if (!created.success) throw new Error(created.error.message)
      if (token !== generation.current) return
      setAffair(created.data)
      setConfirmed(false)
      await transfer(created.data, token)
    })

  const original = affair?.phoneDelivery?.serial
  const originalBinding = options.find((item) => item.serial === original)

  return (
    <section className="company-phone-delivery" aria-label="手机投递">
      <header className="company-phone__header">
        <h4>手机投递 · {accountName}</h4>
        <button type="button" onClick={onManage}>
          管理手机
        </button>
      </header>
      {affair && stage ? (
        <div className="company-phone-delivery__progress">
          <p>
            <strong>{PHONE_STAGE_LABEL[stage]}</strong>
            <span> · 设备 {originalBinding?.deviceLabel ?? original}</span>
          </p>
          <ol>
            {affair.flow.nodes.map((item) => (
              <li key={item.id} className={`is-${item.status}`}>
                {item.title} ·{' '}
                {item.status === 'completed'
                  ? '已完成'
                  : item.status === 'ready'
                    ? '待处理'
                    : '等待上一步'}
                {item.lastResultNote ? <small> {item.lastResultNote}</small> : null}
              </li>
            ))}
          </ol>
          {stage === 'transfer' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run((t) => transfer(affair, t))}
            >
              重新传送到原设备 {originalBinding?.deviceLabel ?? original}
            </button>
          ) : null}
          {stage === 'manual' && original && originalBinding && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => openPhone(original, workspaceRef))}
            >
              打开原手机投屏
            </button>
          )}
          {stage === 'manual' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  updateNode(affair, 1, '本人已在手机 App 中完成操作（人工自述，未核验）'),
                )
              }
            >
              我已在手机 App 中操作完成
            </button>
          ) : null}
          {stage === 'credential' ? (
            <div className="company-phone__form">
              <input
                aria-label="人工凭据"
                placeholder="作品链接或平台编号"
                maxLength={500}
                value={credential}
                onChange={(e) => setCredential(e.target.value)}
              />
              <button
                type="button"
                disabled={busy || !credential.trim()}
                onClick={() =>
                  void run(() => updateNode(affair, 2, `人工凭据：${credential.trim()}（未核验）`))
                }
              >
                登记凭据
              </button>
            </div>
          ) : null}
          {stage === 'awaiting-verification' ? (
            <p className="company-phone__hint">
              人工凭据不等于已核验发布，运营只接收核验通过的作品。
            </p>
          ) : null}
        </div>
      ) : (
        <div className="company-phone-delivery__setup">
          <div className="company-phone-delivery__materials">
            <strong>定稿与配图</strong>
            {materials ? (
              <ul>
                <li>{fileName(materials.markdownPath)}</li>
                {materials.imagePaths.map((item) => (
                  <li key={item}>{fileName(item)}</li>
                ))}
              </ul>
            ) : (
              <p className="company-phone__hint">正在核对定稿…</p>
            )}
            {materials?.blockers.map((item) => (
              <p key={item} className="company-phone__error">
                {item}
              </p>
            ))}
          </div>
          <p>账号：{accountName}</p>
          {options.length === 0 ? (
            <p className="company-phone__hint">该账号还没有绑定手机 App，请先在手机管理中绑定。</p>
          ) : (
            <>
              <select
                aria-label="目标设备"
                value={serial}
                onChange={(e) => {
                  setSerial(e.target.value)
                  setConfirmed(false)
                }}
              >
                <option value="">选择设备</option>
                {options.map((item) => (
                  <option key={item.serial} value={item.serial}>
                    {(item.deviceLabel && item.deviceLabel !== item.serial
                      ? item.deviceLabel + ' · '
                      : '') +
                      item.serial +
                      ' · ' +
                      item.appName}
                  </option>
                ))}
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={!binding || blocked}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                确认把以上定稿与配图传送到 {binding?.deviceLabel ?? '所选设备'}，由我在{' '}
                {binding?.appName ?? 'App'} 中以 {accountName} 人工发布
              </label>
              <button
                type="button"
                disabled={busy || !binding || !confirmed || blocked}
                onClick={() => void start()}
              >
                确认投递到手机
              </button>
            </>
          )}
        </div>
      )}
      {error ? <p className="company-phone__error">{error}</p> : null}
    </section>
  )
}
