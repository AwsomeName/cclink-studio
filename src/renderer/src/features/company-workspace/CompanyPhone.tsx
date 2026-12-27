import { useCallback, useEffect, useRef, useState } from 'react'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import type {
  LegacyPhoneBinding,
  PhoneAppBinding,
  PhoneBindingsResult,
  PhoneSupportedApp,
  PhysicalDevice,
} from '@shared/ipc/android'
import {
  isPhoneAppManualOnly,
  phoneAppByPackage,
  phonePlatformForOrigin,
} from '@shared/ipc/android-phone-apps'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import { useAndroidStore } from '../../stores/android-store'
import {
  assertAndroidDeviceOnline,
  openAndroidMirrorTab,
} from '../android/android-device-controller'
import type { CompanyWebAccountRow } from './use-company-sources'
import {
  bindingsForAccount,
  buildPhoneDeliveryAffairInput,
  defaultSerial,
  findPhoneDelivery,
  phoneAppLabel,
  PHONE_STAGE_LABEL,
  phoneDeliveryStage,
  phoneMaterialsFromInspect,
  phoneStepNode,
  readLegacyBindings,
  withoutLegacy,
  writeLegacyLeftovers,
} from './company-phone-model'
import './company-phone.css'

function message(reason: unknown, fallback: string): string {
  return reason instanceof Error ? reason.message : fallback
}

function fileName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

async function openPhone(serial: string, workspaceRef: LocalWorkspaceRef): Promise<void> {
  await openAndroidMirrorTab(serial, workspaceRef)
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

type LegacyLeftover = LegacyPhoneBinding & { reason: string }

// 同一工作空间的旧绑定只迁移一次，两个面板同时挂载也不会重复提交。
const migrations = new Map<
  string,
  Promise<{ result: PhoneBindingsResult; leftovers: LegacyLeftover[] }>
>()

async function loadBindingsOnce(ref: LocalWorkspaceRef) {
  const legacy = readLegacyBindings(ref)
  if (legacy.length === 0) {
    const result = await window.cclinkStudio.android.getPhoneBindings({ workspacePath: ref.path })
    return { result, leftovers: [] as LegacyLeftover[] }
  }
  const pending =
    migrations.get(ref.path) ??
    window.cclinkStudio.android
      .migrateLegacyPhoneBindings({ workspacePath: ref.path, bindings: legacy })
      .then((migrated) => {
        // 迁移失败时 localStorage 保持原样；成功后只留下需要重选的旧绑定。
        writeLegacyLeftovers(ref, migrated.unresolved)
        return { result: migrated, leftovers: migrated.unresolved }
      })
      .finally(() => migrations.delete(ref.path))
  migrations.set(ref.path, pending)
  return pending
}

/** 绑定只从主进程读写；旧 localStorage 绑定在首次读取时迁移。 */
function usePhoneBindings(ref: LocalWorkspaceRef) {
  const [bindings, setBindings] = useState<PhoneAppBinding[]>([])
  const [leftovers, setLeftovers] = useState<LegacyLeftover[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)

  const apply = useCallback((result: PhoneBindingsResult) => {
    setBindings(result.bindings)
    setNotice(result.notice ?? null)
    setError(null)
  }, [])

  useEffect(() => {
    const token = ++generation.current
    setBindings([])
    setLeftovers([])
    loadBindingsOnce(ref)
      .then(({ result, leftovers: rest }) => {
        if (token !== generation.current) return
        apply(result)
        setLeftovers(rest)
      })
      .catch((reason: unknown) => {
        if (token === generation.current) setError(message(reason, '手机绑定暂不可用'))
      })
    return () => {
      generation.current++
    }
  }, [ref.path, apply])

  const dismissLeftover = useCallback(
    (item: LegacyPhoneBinding) => {
      setLeftovers((current) => {
        const next = withoutLegacy(current, item)
        writeLegacyLeftovers(ref, next)
        return next
      })
    },
    [ref.path],
  )

  return { bindings, leftovers, notice, error, apply, dismissLeftover }
}

function deviceName(device: { serial: string; model?: string }): string {
  return device.model ? device.model + ' · ' + device.serial : device.serial
}

export function CompanyPhone({
  workspaceRef,
  accounts,
}: {
  workspaceRef: LocalWorkspaceRef
  accounts: CompanyWebAccountRow[]
}): React.JSX.Element {
  const { devices, error, refresh } = usePhysicalDevices()
  const phone = usePhoneBindings(workspaceRef)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [draft, setDraft] = useState({ serial: '', packageName: '', accountId: '' })
  const [apps, setApps] = useState<PhoneSupportedApp[] | null>(null)
  const [appsError, setAppsError] = useState<string | null>(null)
  const onlineDevices = devices.filter((item) => item.state === 'device')

  // 选中设备后读取该机已安装的受支持 App；切换设备即丢弃旧结果。
  useEffect(() => {
    setApps(null)
    setAppsError(null)
    if (!draft.serial) return
    let live = true
    window.cclinkStudio.android
      .listPhoneApps({ workspacePath: workspaceRef.path, serial: draft.serial })
      .then((list) => {
        if (live) setApps(list)
      })
      .catch((reason: unknown) => {
        if (live) setAppsError(message(reason, '无法读取手机上的 App'))
      })
    return () => {
      live = false
    }
  }, [draft.serial, workspaceRef.path])

  const selectedApp = apps?.find((item) => item.packageName === draft.packageName) ?? null
  const matchingAccounts = selectedApp
    ? accounts.filter((row) => phonePlatformForOrigin(row.website.origin) === selectedApp.platform)
    : []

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

  const addBinding = async (): Promise<void> => {
    if (!draft.serial || !draft.packageName || !draft.accountId) return
    setBusy('bind')
    try {
      phone.apply(
        await window.cclinkStudio.android.bindPhoneApp({
          workspacePath: workspaceRef.path,
          ...draft,
        }),
      )
      const legacy = phone.leftovers.find(
        (item) => item.serial === draft.serial && item.accountId === draft.accountId,
      )
      if (legacy) phone.dismissLeftover(legacy)
      setDraft({ serial: '', packageName: '', accountId: '' })
      setNotice('已保存绑定')
    } catch (reason) {
      setNotice(message(reason, '绑定失败'))
    } finally {
      setBusy(null)
    }
  }

  const unbind = async (item: PhoneAppBinding): Promise<void> => {
    setBusy('bind')
    try {
      phone.apply(
        await window.cclinkStudio.android.unbindPhoneApp({
          workspacePath: workspaceRef.path,
          serial: item.serial,
          packageName: item.packageName,
        }),
      )
    } catch (reason) {
      setNotice(message(reason, '解除失败'))
    } finally {
      setBusy(null)
    }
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
        只支持本人 USB 或 Wi-Fi ADB 真机。App 内登录由你在手机上完成，这里只记录手机上哪个 App
        对应哪个全局账号。
      </p>
      {error ? <p className="company-phone__error">{error}</p> : null}
      {phone.error ? <p className="company-phone__error">{phone.error}</p> : null}
      {phone.notice ? <p className="company-phone__error">{phone.notice}</p> : null}
      {notice ? <p className="company-phone__notice">{notice}</p> : null}
      <ul className="company-phone__devices">
        {devices.length === 0 ? <li>未发现真机。请用 USB 连接并在手机上允许调试。</li> : null}
        {devices.map((device) => (
          <li key={device.serial}>
            <span>{deviceName(device)}</span>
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
        {phone.bindings.length === 0 && phone.leftovers.length === 0 ? <li>尚未绑定。</li> : null}
        {phone.bindings.map((item) => {
          const app = phoneAppByPackage(item.packageName)
          return (
            <li key={`${item.serial}:${item.packageName}`}>
              <span>{item.deviceLabel ? `${item.deviceLabel} · ${item.serial}` : item.serial}</span>
              <span>
                {phoneAppLabel(item.packageName)}
                {app && isPhoneAppManualOnly(app) ? '（仅人工操作）' : ''}
              </span>
              <span>{accountName(item.accountId)}</span>
              <button type="button" disabled={!!busy} onClick={() => void unbind(item)}>
                解除
              </button>
            </li>
          )
        })}
        {phone.leftovers.map((item) => (
          <li key={`legacy:${item.serial}:${item.accountId}:${item.appName}`}>
            <span>{item.deviceLabel ?? item.serial}</span>
            <span>旧绑定「{item.appName}」</span>
            <span>{accountName(item.accountId)}</span>
            <span className="company-phone__error">{item.reason}</span>
            <button
              type="button"
              onClick={() => setDraft({ serial: item.serial, packageName: '', accountId: '' })}
            >
              重选
            </button>
            <button type="button" onClick={() => phone.dismissLeftover(item)}>
              移除
            </button>
          </li>
        ))}
      </ul>
      <div className="company-phone__form">
        <select
          aria-label="设备"
          value={draft.serial}
          onChange={(e) => setDraft({ serial: e.target.value, packageName: '', accountId: '' })}
        >
          <option value="">选择在线手机</option>
          {onlineDevices.map((device) => (
            <option key={device.serial} value={device.serial}>
              {deviceName(device)}
            </option>
          ))}
          {draft.serial && !onlineDevices.some((item) => item.serial === draft.serial) ? (
            <option value={draft.serial}>{draft.serial}（未在线）</option>
          ) : null}
        </select>
        <select
          aria-label="App"
          value={draft.packageName}
          disabled={!apps || apps.length === 0}
          onChange={(e) => setDraft({ ...draft, packageName: e.target.value, accountId: '' })}
        >
          <option value="">
            {!draft.serial
              ? '先选择手机'
              : appsError
                ? '无法读取 App'
                : !apps
                  ? '正在读取已安装的 App…'
                  : apps.length === 0
                    ? '没有已安装的受支持 App'
                    : '选择手机上的 App'}
          </option>
          {apps?.map((item) => (
            <option key={item.packageName} value={item.packageName}>
              {item.label}
              {item.manualOnly ? '（仅人工操作）' : ''}
            </option>
          ))}
        </select>
        <select
          aria-label="账号"
          value={draft.accountId}
          disabled={!selectedApp}
          onChange={(e) => setDraft({ ...draft, accountId: e.target.value })}
        >
          <option value="">
            {selectedApp && matchingAccounts.length === 0
              ? `没有${selectedApp.label}账号`
              : '选择全局账号'}
          </option>
          {matchingAccounts.map((row) => (
            <option key={row.account.id} value={row.account.id}>
              {row.website.name} · {row.account.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void addBinding()}
          disabled={!!busy || !draft.serial || !draft.packageName || !draft.accountId}
        >
          保存绑定
        </button>
      </div>
      {appsError ? <p className="company-phone__error">{appsError}</p> : null}
    </section>
  )
}

interface PhoneMaterials {
  hash?: string
  markdownPath: string
  imagePaths: string[]
  blockers: string[]
}

export function CompanyPhoneDelivery({
  workspaceRef,
  account,
  markdownPath,
  onManage,
  submission,
  affairId,
  onCreated,
}: {
  submission?: WebAffair['submission']
  affairId?: string | null
  onCreated?: (affair: WebAffair) => void
  workspaceRef: LocalWorkspaceRef
  account: CompanyWebAccountRow
  markdownPath: string
  onManage: () => void
}): React.JSX.Element {
  const accountId = account.account.id
  const accountName = account.account.label
  const phone = usePhoneBindings(workspaceRef)
  const options = bindingsForAccount(phone.bindings, accountId)
  const optionKey = options.map((item) => `${item.serial}:${item.packageName}`).join('|')
  const [serial, setSerial] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [affair, setAffair] = useState<WebAffair | null>(null)
  const [materials, setMaterials] = useState<PhoneMaterials | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [credential, setCredential] = useState('')
  // 异步防切换：上下文变化即递增，旧请求结果一律丢弃。
  const generation = useRef(0)
  const contextKey = `${workspaceRef.path}\n${accountId}\n${markdownPath}`

  const lookup = useRef(0)
  const loadAffair = useCallback(
    async (token: number) => {
      try {
        const request = ++lookup.current
        const result = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
        if (token !== generation.current || request !== lookup.current) return
        if (!result.success) throw new Error(result.error.message)
        const current = findPhoneDelivery(
          result.data.affairs.filter((item) => !affairId || item.id === affairId),
          accountId,
          markdownPath,
        )
        if (affairId && !current) throw Error('原手机投递记录不可用')
        setAffair(current)
      } catch (reason) {
        if (token === generation.current) setError(message(reason, '投递记录暂不可用'))
      }
    },
    [contextKey, affairId],
  )

  const loadMaterials = useCallback(
    async (token: number) => {
      try {
        const result = await window.cclinkStudio.articlePublishing.inspectSource({
          workspaceRef,
          markdownPath,
          submission,
        })
        if (token !== generation.current) return
        if (!result.success) throw new Error(result.error.message)
        setMaterials({
          ...phoneMaterialsFromInspect(result.data),
          hash: result.data.phoneMaterialsHash,
        })
      } catch (reason) {
        if (token === generation.current) {
          setMaterials(null)
          setError(message(reason, '无法读取定稿'))
        }
      }
    },
    [contextKey, submission],
  )

  useEffect(() => {
    generation.current += 1
    const token = generation.current
    setAffair(null)
    setMaterials(null)
    setConfirmed(false)
    setBusy(false)
    setError(null)
    setNotice(null)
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
  const bindingApp = binding ? phoneAppByPackage(binding.packageName) : null
  const stage = affair ? phoneDeliveryStage(affair) : null
  const blocked = !materials || materials.blockers.length > 0

  const run = async (task: (token: number) => Promise<void>): Promise<void> => {
    const token = generation.current
    setBusy(true)
    setError(null)
    setNotice(null)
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

  /** 人工步骤（本人提交、登记凭据）；设备步骤只能由主进程按真实结果更新。 */
  const completeManualStep = async (
    current: WebAffair,
    step: 'manual' | 'credential',
    resultNote: string,
  ): Promise<void> => {
    const target = phoneStepNode(current, step)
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

  /** 传送只发往事务登记的原始设备；结果由主进程核对后写入首个步骤。 */
  const transfer = async (current: WebAffair, token: number): Promise<void> => {
    const original = current.phoneDelivery?.serial
    if (!original) throw new Error('该事务未登记手机设备')
    const result = await window.cclinkStudio.android.pushPhoneDelivery({
      workspacePath: workspaceRef.path,
      affairId: current.id,
      serial: original,
    })
    if (token !== generation.current) return
    if (!result.ok) throw new Error(`传送未完成：${result.message}`)
    setNotice(
      result.mediaScan.failed.length
        ? `已传送并核对大小，但 ${result.mediaScan.failed.join('、')} 未能请求媒体库扫描，App 相册里可能暂时看不到`
        : `已传送 ${result.files.length} 个文件并核对大小`,
    )
  }

  const openApp = async (current: WebAffair, token: number): Promise<void> => {
    const original = current.phoneDelivery?.serial
    if (!original) throw new Error('该事务未登记手机设备')
    const result = await window.cclinkStudio.android.openPhoneDeliveryApp({
      workspacePath: workspaceRef.path,
      affairId: current.id,
      serial: original,
    })
    if (token !== generation.current) return
    if (!result.ok) throw new Error(`打开 App 未完成：${result.message}`)
    setNotice(`已在手机打开${phoneAppLabel(result.packageName)}，前台已核对`)
  }

  const start = () =>
    run(async (token) => {
      if (!binding || !confirmed || !materials || materials.blockers.length > 0)
        throw new Error('请先核对定稿、设备与账号并确认')
      const target = binding
      const picked = materials
      await assertAndroidDeviceOnline(target.serial)
      if (token !== generation.current) return
      if (submission) {
        const checked = await window.cclinkStudio.articlePublishing.inspectSource({
          workspaceRef,
          markdownPath,
          submission,
        })
        if (token !== generation.current) return
        if (
          !checked.success ||
          !picked.hash ||
          checked.data.phoneMaterialsHash !== picked.hash ||
          checked.data.blockers.length ||
          JSON.stringify(checked.data.phoneImagePaths) !== JSON.stringify(picked.imagePaths)
        ) {
          setConfirmed(false)
          throw Error('投递原稿或图片已变化，请刷新清单后重新确认')
        }
      }
      const created = await window.cclinkStudio.webAffairs.createAffair({
        ...(submission && { submission }),
        ...buildPhoneDeliveryAffairInput({
          workspaceRef,
          accountId,
          accountLabel: accountName,
          principalId: account.account.principalId,
          markdownPath: picked.markdownPath,
          imagePaths: picked.imagePaths,
          binding: target,
          materialsHash: picked.hash,
        }),
      })
      if (!created.success) throw new Error(created.error.message)
      if (token !== generation.current) return onCreated?.(created.data)
      setAffair(created.data)
      setConfirmed(false)
      try {
        await transfer(created.data, token)
      } finally {
        onCreated?.(created.data)
      }
    })

  const original = affair?.phoneDelivery?.serial
  const originalBinding = options.find((item) => item.serial === original)
  const originalLabel = originalBinding?.deviceLabel ?? original
  const affairApp = affair?.phoneDelivery?.packageName
    ? phoneAppByPackage(affair.phoneDelivery.packageName)
    : null

  return (
    <section className="company-phone-delivery" aria-label="手机投递">
      <header className="company-phone__header">
        <h4>手机投递 · {accountName}</h4>
        <button type="button" onClick={onManage}>
          管理手机
        </button>
      </header>
      {phone.error ? <p className="company-phone__error">{phone.error}</p> : null}
      {affairId && !affair ? (
        <p>正在核对原手机投递…</p>
      ) : affair && stage ? (
        <div className="company-phone-delivery__progress">
          <p>
            <strong>{PHONE_STAGE_LABEL[stage]}</strong>
            <span> · 设备 {originalLabel}</span>
            {affairApp ? <span> · {affairApp.label}</span> : null}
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
              重新传送到原设备 {originalLabel}
            </button>
          ) : null}
          {stage === 'open-app' && affairApp ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run((t) => openApp(affair, t))}
            >
              在 {originalLabel} 打开{affairApp.label}并核对前台
            </button>
          ) : null}
          {stage === 'manual' && affairApp && isPhoneAppManualOnly(affairApp) ? (
            <p className="company-phone__hint">
              {affairApp.label}不允许自动投稿，请在手机上自己填写并提交。
            </p>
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
                  completeManualStep(
                    affair,
                    'manual',
                    '本人已在手机 App 中填写并提交（人工自述，未核验）',
                  ),
                )
              }
            >
              我已在 App 内提交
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
                  void run(() =>
                    completeManualStep(
                      affair,
                      'credential',
                      `人工凭据：${credential.trim()}（未核验）`,
                    ),
                  )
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
                  <option key={`${item.serial}:${item.packageName}`} value={item.serial}>
                    {(item.deviceLabel && item.deviceLabel !== item.serial
                      ? item.deviceLabel + ' · '
                      : '') +
                      item.serial +
                      ' · ' +
                      phoneAppLabel(item.packageName)}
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
                {bindingApp?.label ?? 'App'} 中以 {accountName} 填写并提交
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
      {notice ? <p className="company-phone__notice">{notice}</p> : null}
      {error ? <p className="company-phone__error">{error}</p> : null}
    </section>
  )
}
