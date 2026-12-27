import { useState } from 'react'
import { hostScope } from '@shared/hosts'
import { useToastStore } from '../../components/common/Toast'
import { useAndroidStore } from '../../stores/android-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  activateAndroidPhysicalDevice,
  openAndroidMirrorTab,
  refreshAndroidHostsSnapshot,
} from '../android/android-device-controller'
import { HostDialog } from './HostDialog'
import { hostErrorText, openHostDialog } from './hosts-store'
import { selectHost } from './navigation'
import './hosts.css'

const toast = useToastStore.getState().show

export function ConnectAndroidDialog({
  initialTab = 'wifi',
}: {
  initialTab?: 'wifi' | 'usb'
}): React.ReactElement {
  const [tab, setTab] = useState<'wifi' | 'usb'>(initialTab)
  const adbAvailable = useAndroidStore((s) => s.adbAvailable)
  const physicalDevices = useAndroidStore((s) => s.physicalDevices)
  const usbOnline = physicalDevices.filter(
    (item) =>
      !item.isEmulator &&
      item.state === 'device' &&
      (item.transport ? item.transport === 'usb' : !item.serial.includes(':')),
  )

  const [pairAddr, setPairAddr] = useState('')
  const [pairCode, setPairCode] = useState('')
  const [pairMessage, setPairMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const [connectAddr, setConnectAddr] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const [note, setNote] = useState('')
  const [selectedUsbSerial, setSelectedUsbSerial] = useState(usbOnline[0]?.serial ?? '')
  const [tcpipResult, setTcpipResult] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const disabledByAdb = adbAvailable === false

  async function handlePair(): Promise<void> {
    if (busy) return
    setError(null)
    setPairMessage(null)
    const address = pairAddr.trim()
    const pairingCode = pairCode.trim()
    if (!address || !pairingCode) {
      setError('请填写无线调试弹窗里的配对地址（IP:端口）和配对码')
      return
    }
    setBusy(true)
    try {
      const result = await window.cclinkStudio.android.pairWifi({ address, pairingCode })
      // 配对码是一次性口令，提交后立即清空输入框。
      setPairCode('')
      setPairMessage({ ok: result.success, text: result.message })
      if (result.success) {
        const ip = address.replace(/:\d+$/, '')
        if (!connectAddr.trim() && ip) setConnectAddr(`${ip}:`)
        toast('无线调试配对成功，请继续输入连接端口', 'success')
      } else {
        setError(result.message)
      }
    } catch (reason) {
      setPairCode('')
      setError(hostErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function handleConnectWifi(): Promise<void> {
    if (busy) return
    setError(null)
    const address = connectAddr.trim()
    if (!address) {
      setError('请填写手机无线调试主界面的连接地址（IP:端口）')
      return
    }
    setBusy(true)
    try {
      const result = await window.cclinkStudio.android.connectWifi({
        address,
        ...(deviceName.trim() ? { name: deviceName.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      if (!result.success) {
        setError(result.message)
        return
      }
      await refreshAndroidHostsSnapshot()
      const displayName = result.knownDevice?.name || deviceName.trim() || address
      selectHost('android:' + address, displayName)
      openHostDialog(null)
      toast(`已连接并记住 ${displayName}`, 'success')
    } catch (reason) {
      setError(hostErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function handleEnableTcpip(): Promise<void> {
    const serial = selectedUsbSerial || usbOnline[0]?.serial
    if (!serial || busy) return
    setError(null)
    setTcpipResult(null)
    setBusy(true)
    try {
      const result = await window.cclinkStudio.android.enableTcpip({ serial, port: 5555 })
      if (!result.success) {
        setError(result.message)
        return
      }
      setTcpipResult(result.message)
      if (result.address) {
        setConnectAddr(result.address)
        const matched = usbOnline.find((item) => item.serial === serial)
        if (!deviceName.trim() && matched?.model) setDeviceName(`${matched.model} (Wi-Fi)`)
        setTab('wifi')
        toast(`已开启 tcpip 5555，已自动填入 ${result.address}`, 'success')
      } else {
        toast(result.message, 'success')
      }
    } catch (reason) {
      setError(hostErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <HostDialog
      title="连接 Android 真机（ADB）"
      busy={busy}
      footer={
        <div className="hosts-dialog-buttons">
          <button
            type="button"
            className="hosts-btn"
            disabled={busy}
            onClick={() => openHostDialog(null)}
          >
            取消
          </button>
          {tab === 'wifi' && (
            <button
              type="button"
              className="hosts-btn primary"
              disabled={busy || disabledByAdb}
              onClick={() => void handleConnectWifi()}
            >
              {busy ? '连接中…' : '连接并记住'}
            </button>
          )}
        </div>
      }
    >
      {disabledByAdb && (
        <div className="hosts-notice warn" role="alert">
          <strong>未检测到本机 adb</strong>：Studio 不会自动下载 Android SDK。请先在本机安装 Android
          Platform-Tools（macOS 可运行 <code>brew install --cask android-platform-tools</code>
          ），或设置 <code>ANDROID_HOME</code> 后点左侧刷新。
        </div>
      )}

      <div className="hosts-dialog-tabs" role="tablist" aria-label="Android 连接方式">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'wifi'}
          onClick={() => {
            setTab('wifi')
            setError(null)
          }}
        >
          Wi-Fi 无线调试（推荐 · Android 11+）
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'usb'}
          onClick={() => {
            setTab('usb')
            setError(null)
          }}
        >
          USB 直连 / USB 转 Wi-Fi
        </button>
      </div>

      {tab === 'wifi' ? (
        <div className="hosts-android-steps">
          <section className="hosts-step-box">
            <div className="hosts-line">
              <strong>第 1 步 · 首次无线配对（已配对过可跳过）</strong>
              <span className="hosts-muted">adb pair · 配对码用完即焚</span>
            </div>
            <div className="hosts-form">
              <label>
                配对地址（无线调试弹窗中的 IP:端口）
                <input
                  value={pairAddr}
                  disabled={busy || disabledByAdb}
                  placeholder="例如 192.168.31.88:37129"
                  onChange={(event) => setPairAddr(event.target.value)}
                />
              </label>
              <label>
                6 位无线配对码（绝不落盘）
                <input
                  data-studio-credential=""
                  value={pairCode}
                  disabled={busy || disabledByAdb}
                  placeholder="例如 482910"
                  onChange={(event) => setPairCode(event.target.value)}
                />
              </label>
            </div>
            <div className="hosts-line" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="hosts-btn"
                disabled={busy || disabledByAdb}
                onClick={() => void handlePair()}
              >
                执行配对 (adb pair)
              </button>
              {pairMessage ? (
                <span className={pairMessage.ok ? 'hosts-ok' : 'hosts-error'}>
                  {pairMessage.text}
                </span>
              ) : (
                <span className="hosts-muted">配对完成后看无线调试主界面的连接端口</span>
              )}
            </div>
          </section>

          <section className="hosts-step-box">
            <div className="hosts-line">
              <strong>第 2 步 · 连接并记住设备</strong>
              <span className="hosts-muted">注意：连接端口 ≠ 配对端口</span>
            </div>
            <div className="hosts-form">
              <label className="full">
                连接地址（无线调试主界面的 IP:端口）
                <input
                  data-autofocus
                  value={connectAddr}
                  disabled={busy || disabledByAdb}
                  placeholder="例如 192.168.31.88:43195"
                  onChange={(event) => setConnectAddr(event.target.value)}
                />
              </label>
              <label>
                设备名称 / 别名（方便识别）
                <input
                  value={deviceName}
                  disabled={busy || disabledByAdb}
                  placeholder="例如 Pixel 8 · 测试主力"
                  onChange={(event) => setDeviceName(event.target.value)}
                />
              </label>
              <label>
                用途备注（可选）
                <input
                  value={note}
                  disabled={busy || disabledByAdb}
                  placeholder="例如 日常回归与投屏调试"
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
            </div>
          </section>
        </div>
      ) : (
        <div className="hosts-android-steps">
          <div className="hosts-notice">
            <strong>USB 真机自动发现</strong>：用数据线连接手机并开启「开发者选项 → USB
            调试」，设备会自动出现在左侧「Android
            设备」分组。首次连接请在手机端勾选“一律允许使用这台计算机进行调试”。
          </div>
          <section className="hosts-step-box">
            <div className="hosts-line">
              <strong>可选：将已连 USB 手机开启 Wi-Fi 端口（adb tcpip 5555）</strong>
              <span className="hosts-tag warn">仅建议受信局域网</span>
            </div>
            <p className="hosts-muted" style={{ margin: '6px 0 8px' }}>
              <code>tcpip 5555</code> 为无 TLS 的局域网明文端口，公共网络请优先用 Android 11+
              无线调试。部分国产 ROM（小米 / 华为 / OPPO）需开启“仅充电模式下允许 ADB
              调试”，否则拔线会立即关闭 adbd。
            </p>
            {usbOnline.length > 0 ? (
              <div className="hosts-form">
                <label className="full">
                  选择当前在线的 USB 手机
                  <select
                    value={selectedUsbSerial || usbOnline[0]?.serial || ''}
                    disabled={busy || disabledByAdb}
                    onChange={(event) => setSelectedUsbSerial(event.target.value)}
                  >
                    {usbOnline.map((device) => (
                      <option key={device.serial} value={device.serial}>
                        {device.model ? `${device.model} (${device.serial})` : device.serial}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : (
              <p className="hosts-muted">当前未检测到已授权的在线 USB 手机。</p>
            )}
            <div className="hosts-line" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="hosts-btn"
                disabled={busy || disabledByAdb || usbOnline.length === 0}
                onClick={() => void handleEnableTcpip()}
              >
                开启 tcpip 5555 并获取局域网地址
              </button>
              <button
                type="button"
                className="hosts-btn"
                disabled={busy}
                onClick={() => void refreshAndroidHostsSnapshot()}
              >
                重新扫描 USB 设备
              </button>
            </div>
            {tcpipResult && <p className="hosts-notice ok">{tcpipResult}</p>}
          </section>
        </div>
      )}

      {error && (
        <p className="hosts-error" role="alert" style={{ marginTop: 10 }}>
          {error}
        </p>
      )}
    </HostDialog>
  )
}

export function ReconnectAndroidDialog({ knownId }: { knownId: string }): React.ReactElement {
  const known = useAndroidStore((s) => s.knownDevices.find((item) => item.id === knownId))
  const [address, setAddress] = useState(known?.address ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(): Promise<void> {
    if (!known || busy) return
    const nextAddress = address.trim()
    if (!nextAddress) {
      setError('请输入新的 IP:端口')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.android.connectWifi({
        address: nextAddress,
        knownId: known.id,
        name: known.name,
        note: known.note,
      })
      if (!result.success) {
        setError(result.message)
        return
      }
      await refreshAndroidHostsSnapshot()
      selectHost('android:' + nextAddress, known.name)
      openHostDialog(null)
      toast(`已更新地址并重连 ${known.name}`, 'success')
    } catch (reason) {
      setError(hostErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <HostDialog
      title="更新端口并重连 Wi-Fi 手机"
      busy={busy}
      footer={
        <div className="hosts-dialog-buttons">
          <button
            type="button"
            className="hosts-btn"
            disabled={busy}
            onClick={() => openHostDialog(null)}
          >
            取消
          </button>
          <button
            type="button"
            className="hosts-btn primary"
            disabled={busy || !known}
            onClick={() => void handleSubmit()}
          >
            {busy ? '连接中…' : '更新地址并连接'}
          </button>
        </div>
      }
    >
      <p className="hosts-muted" style={{ marginTop: 0 }}>
        Android 11+ 重开无线调试后连接端口会变化。输入新的 IP:端口后将保留原备注名和备注。
      </p>
      <div className="hosts-form">
        <label className="full">
          设备名称
          <input value={known?.name ?? '未找到记录'} disabled />
        </label>
        <label className="full">
          新的连接地址（IP:端口）
          <input
            data-autofocus
            value={address}
            disabled={busy}
            placeholder="例如 192.168.31.156:42819"
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
      </div>
      {error && (
        <p className="hosts-error" role="alert" style={{ marginTop: 10 }}>
          {error}
        </p>
      )}
    </HostDialog>
  )
}

export function EditAndroidDialog({
  serial,
  knownId,
  name: initialName,
  address: initialAddress,
  note: initialNote,
}: {
  serial: string
  knownId?: string
  name: string
  address: string
  note: string
}): React.ReactElement {
  const [name, setName] = useState(initialName)
  const [address, setAddress] = useState(initialAddress)
  const [note, setNote] = useState(initialNote)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSave(): Promise<void> {
    if (busy) return
    if (!name.trim()) {
      setError('设备名称不能为空')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const saved = await window.cclinkStudio.android.upsertKnownDevice({
        ...(knownId ? { id: knownId } : {}),
        name: name.trim(),
        address: address.trim(),
        note: note.trim(),
      })
      await refreshAndroidHostsSnapshot()
      if (serial === saved.device.address) {
        selectHost('android:' + serial, saved.device.name)
      }
      openHostDialog(null)
      toast(`已保存「${saved.device.name}」的备注`, 'success')
    } catch (reason) {
      setError(hostErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <HostDialog
      title="编辑 Wi-Fi 手机备注与地址"
      busy={busy}
      footer={
        <div className="hosts-dialog-buttons">
          <button
            type="button"
            className="hosts-btn"
            disabled={busy}
            onClick={() => openHostDialog(null)}
          >
            取消
          </button>
          <button
            type="button"
            className="hosts-btn primary"
            disabled={busy}
            onClick={() => void handleSave()}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      }
    >
      <div className="hosts-form">
        <label className="full">
          设备名称 / 别名
          <input
            data-autofocus
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="full">
          记住的 Wi-Fi 地址（IP:端口）
          <input
            value={address}
            disabled={busy}
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
        <label className="full">
          用途备注
          <input
            value={note}
            disabled={busy}
            placeholder="例如 实验室测试机"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
      </div>
      {error && (
        <p className="hosts-error" role="alert" style={{ marginTop: 10 }}>
          {error}
        </p>
      )}
    </HostDialog>
  )
}

export function SwitchAndroidConfirmDialog({
  serial,
  name,
  openMirror,
  currentName,
}: {
  serial: string
  name: string
  openMirror: boolean
  currentName: string
}): React.ReactElement {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleConfirm(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const ref = useWorkspaceStore.getState().activeWorkspaceRef
      if (openMirror && ref.kind === 'local') {
        await openAndroidMirrorTab(serial, ref, {
          title: `${name} · 投屏`,
          tabScope: hostScope('android:' + serial),
        })
      } else {
        await activateAndroidPhysicalDevice(serial)
      }
      await refreshAndroidHostsSnapshot()
      openHostDialog(null)
      toast(openMirror ? `已切换并打开「${name}」投屏` : `已将「${name}」设为活跃设备`, 'success')
    } catch (reason) {
      setError(hostErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <HostDialog
      title="切换当前活跃 Android 设备？"
      busy={busy}
      footer={
        <div className="hosts-dialog-buttons">
          <button
            type="button"
            className="hosts-btn"
            disabled={busy}
            onClick={() => openHostDialog(null)}
          >
            保持原设备
          </button>
          <button
            type="button"
            className="hosts-btn primary"
            data-autofocus
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy ? '切换中…' : '确认切换并继续'}
          </button>
        </div>
      }
    >
      <p style={{ marginTop: 0 }}>
        当前活跃设备是 <strong>{currentName}</strong>。切换为 <strong>{name}</strong>
        后，将断开原设备的投屏与 AI 屏幕操控绑定，并由新设备接管。
      </p>
      <div className="hosts-notice warn">
        一期保持全局单路活跃投屏与 AI 操控模型（与「我的公司 → 手机管理」共用）；多台手机已打开的{' '}
        <strong>ADB Shell 终端</strong> 互不影响，仍会在后台保活。
      </div>
      {error && (
        <p className="hosts-error" role="alert" style={{ marginTop: 10 }}>
          {error}
        </p>
      )}
    </HostDialog>
  )
}
