import { useEffect, useState } from 'react'
import { hostScope } from '@shared/hosts'
import type { AndroidScreenState } from '@shared/ipc/android'
import { useToastStore } from '../../components/common/Toast'
import { useAndroidStore } from '../../stores/android-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { copyTextToClipboard } from '../../utils/clipboard'
import {
  activateAndroidPhysicalDevice,
  deactivateAndroidPhysicalDevice,
  openAndroidMirrorTab,
  refreshAndroidHostsSnapshot,
} from '../android/android-device-controller'
import { useHostEntries, type HostEntry } from './host-entries'
import { openHostTerminal } from './host-terminals'
import { hostErrorText, openHostDialog } from './hosts-store'
import { selectHost } from './navigation'
import './hosts.css'

const toast = useToastStore.getState().show

function screenStateLabel(state: AndroidScreenState | null): string {
  switch (state) {
    case 'unlocked':
      return '亮屏 · 已解锁'
    case 'locked':
      return '亮屏 · 已锁屏'
    case 'screen-off':
      return '已息屏'
    case 'unknown':
      return '未获取到屏幕状态'
    default:
      return '检测中…'
  }
}

export function AndroidHostOverview({
  entry,
  busy,
  run,
}: {
  entry: HostEntry
  busy: boolean
  run: (action: () => Promise<unknown>) => void
}): React.ReactElement {
  const android = entry.android!
  const entries = useHostEntries()
  const adbAvailable = useAndroidStore((s) => s.adbAvailable)
  const activeSerial = useAndroidStore((s) => s.activeSerial)
  const [screenState, setScreenState] = useState<AndroidScreenState | null>(null)

  const online = adbAvailable !== false && android.state === 'device'
  const isActive = online && android.active

  useEffect(() => {
    if (!online) {
      setScreenState(null)
      return
    }
    let alive = true
    setScreenState(null)
    void window.cclinkStudio.android
      .getDeviceScreenState(android.serial)
      .then((res) => {
        if (alive) setScreenState(res.state)
      })
      .catch(() => {
        if (alive) setScreenState('unknown')
      })
    return () => {
      alive = false
    }
  }, [online, android.serial])

  const currentActiveName = (): string => {
    if (!activeSerial) return ''
    const matched = entries.find((item) => item.android?.serial === activeSerial)
    return matched?.name ?? activeSerial
  }

  function requestActivate(openMirror: boolean): void {
    if (!online) return
    if (activeSerial && activeSerial !== android.serial) {
      openHostDialog({
        kind: 'confirm-switch-android',
        serial: android.serial,
        name: entry.name,
        openMirror,
        currentName: currentActiveName(),
      })
      return
    }
    run(async () => {
      const ref = useWorkspaceStore.getState().activeWorkspaceRef
      if (openMirror && ref.kind === 'local') {
        await openAndroidMirrorTab(android.serial, ref, {
          title: `${entry.name} · 投屏`,
          tabScope: hostScope(entry.id),
        })
        toast(`已连接并打开「${entry.name}」投屏`, 'success')
      } else {
        await activateAndroidPhysicalDevice(android.serial)
        toast(`已将「${entry.name}」设为当前活跃设备`, 'success')
      }
      await refreshAndroidHostsSnapshot()
    })
  }

  function handleDeactivate(): void {
    run(async () => {
      await deactivateAndroidPhysicalDevice()
      const tabStore = useTabStore.getState()
      for (const tab of tabStore.tabs) {
        if (tab.type === 'android' && tab.tabScope === hostScope(entry.id)) {
          tabStore.closeTab(tab.id)
        }
      }
      await refreshAndroidHostsSnapshot()
      toast('已取消活跃状态并断开投屏', 'success')
    })
  }

  function handleDisconnectWifi(): void {
    run(async () => {
      const result = await window.cclinkStudio.android.disconnectWifi(android.serial)
      const tabStore = useTabStore.getState()
      for (const tab of tabStore.tabs) {
        if (tab.type === 'android' && tab.tabScope === hostScope(entry.id)) {
          tabStore.closeTab(tab.id)
        }
      }
      await refreshAndroidHostsSnapshot()
      if (android.known) {
        selectHost('android-known:' + android.known.id, android.known.name)
      }
      toast(result.message || `已断开 ${entry.name}`, result.success ? 'success' : 'error')
    })
  }

  function handleQuickReconnect(): void {
    const known = android.known
    if (!known) return
    run(async () => {
      const result = await window.cclinkStudio.android.connectWifi({
        address: known.address,
        knownId: known.id,
        name: known.name,
        note: known.note,
      })
      if (!result.success) {
        toast(`${result.message}（若无线调试端口已变化，请点「更新端口重连」）`, 'error')
        return
      }
      await refreshAndroidHostsSnapshot()
      selectHost('android:' + known.address, known.name)
      toast(`已重连 ${known.name}`, 'success')
    })
  }

  function handleRemoveKnown(): void {
    const known = android.known
    if (!known) return
    run(async () => {
      const { response } = await window.cclinkStudio.dialog.showMessageBox({
        type: 'warning',
        title: '移除已记忆 Android 设备',
        message: `从已知列表移除“${known.name}”吗？`,
        detail: '只会删除 Studio 记住的备注名和上次 Wi-Fi 地址，不会改动手机本身。',
        buttons: ['移除', '取消'],
        defaultId: 1,
        cancelId: 1,
      })
      if (response !== 0) return
      await window.cclinkStudio.android.removeKnownDevice(known.id)
      await refreshAndroidHostsSnapshot()
      selectHost('local', '本机')
      toast(`已移除 ${known.name}`, 'success')
    })
  }

  const shellCommand = `adb -s ${android.serial} shell`

  return (
    <>
      <header className="hosts-hero">
        <div>
          <div className="hosts-hero-title">
            <h1>{entry.name}</h1>
            <span className={`hosts-pill ${entry.status}`} role="status">
              {entry.statusText}
            </span>
            {isActive && <span className="hosts-tag active-dev">当前活跃 · AI 可操作</span>}
            {android.known && <span className="hosts-tag remembered">已记忆备注与地址</span>}
          </div>
          <p className="hosts-muted">{android.known?.note || entry.subtitle}</p>
        </div>

        <div className="hosts-buttons">
          {online && (
            <>
              <button
                type="button"
                className="hosts-btn primary"
                disabled={busy}
                onClick={() => requestActivate(true)}
              >
                连接并打开投屏
              </button>
              <button
                type="button"
                className="hosts-btn"
                disabled={busy}
                onClick={() => run(() => openHostTerminal(entry.id, entry.name))}
              >
                &gt;_ 打开 ADB Shell
              </button>
              {isActive ? (
                <button
                  type="button"
                  className="hosts-btn"
                  disabled={busy}
                  onClick={handleDeactivate}
                >
                  取消活跃
                </button>
              ) : (
                <button
                  type="button"
                  className="hosts-btn"
                  disabled={busy}
                  onClick={() => requestActivate(false)}
                >
                  设为活跃（给 AI）
                </button>
              )}
              {android.transport === 'wifi' && (
                <>
                  <button
                    type="button"
                    className="hosts-btn"
                    disabled={busy}
                    onClick={() =>
                      openHostDialog({
                        kind: 'edit-android',
                        serial: android.serial,
                        knownId: android.known?.id,
                        name: entry.name,
                        address: android.known?.address ?? android.serial,
                        note: android.known?.note ?? '',
                      })
                    }
                  >
                    编辑备注
                  </button>
                  <button
                    type="button"
                    className="hosts-btn danger"
                    disabled={busy}
                    onClick={handleDisconnectWifi}
                  >
                    断开 Wi-Fi
                  </button>
                </>
              )}
            </>
          )}

          {android.state === 'unauthorized' && adbAvailable !== false && (
            <button
              type="button"
              className="hosts-btn primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await refreshAndroidHostsSnapshot()
                  toast('已重新扫描设备授权状态', 'success')
                })
              }
            >
              重新检测授权
            </button>
          )}

          {android.state === 'offline' && android.known && (
            <>
              <button
                type="button"
                className="hosts-btn primary"
                disabled={busy || adbAvailable === false}
                onClick={handleQuickReconnect}
              >
                一键重连
              </button>
              <button
                type="button"
                className="hosts-btn"
                disabled={busy || adbAvailable === false}
                onClick={() =>
                  openHostDialog({ kind: 'reconnect-android', knownId: android.known!.id })
                }
              >
                更新端口重连
              </button>
              <button
                type="button"
                className="hosts-btn"
                disabled={busy}
                onClick={() =>
                  openHostDialog({
                    kind: 'edit-android',
                    serial: android.serial,
                    knownId: android.known!.id,
                    name: android.known!.name,
                    address: android.known!.address,
                    note: android.known!.note,
                  })
                }
              >
                编辑备注
              </button>
              <button
                type="button"
                className="hosts-btn danger"
                disabled={busy}
                onClick={handleRemoveKnown}
              >
                移除记忆
              </button>
            </>
          )}
        </div>
      </header>

      {adbAvailable === false && (
        <div className="hosts-notice warn" role="alert">
          <strong>未检测到本机 adb</strong>：SSH 与远程协作主机不受影响。安装 Android Platform-Tools
          后刷新即可恢复连接与投屏。
        </div>
      )}

      {android.state === 'unauthorized' && adbAvailable !== false && (
        <div className="hosts-notice warn" role="status">
          <strong>等待手机授权 USB 调试</strong>：请解锁手机屏幕，在弹出的「允许 USB
          调试吗？」窗口勾选“一律允许使用这台计算机进行调试”并确认，然后点上方「重新检测授权」。
        </div>
      )}

      {online && !isActive && (
        <div className="hosts-notice">
          <strong>安全浏览模式</strong>
          ：点击侧栏查看概览不会自动切换或踢断其他正在投屏或被 AI
          操控的手机。需要操作这台手机时再点「连接并打开投屏」或「设为活跃（给 AI）」。
        </div>
      )}

      <section className="hosts-card">
        <div className="hosts-line">
          <h2>
            ADB 连接通道
            <small>状态归属：src/main/android（只读投影）</small>
          </h2>
          {android.transport === 'wifi' && android.known && (
            <button
              type="button"
              className="hosts-btn"
              disabled={busy || adbAvailable === false}
              onClick={() =>
                openHostDialog({ kind: 'reconnect-android', knownId: android.known!.id })
              }
            >
              修改 IP / 端口
            </button>
          )}
        </div>
        <dl>
          <div>
            <dt>传输通道</dt>
            <dd>{android.transport === 'usb' ? 'USB 数据线直连' : 'Wi-Fi 无线调试 (ADB)'}</dd>
          </div>
          <div>
            <dt>当前 Serial / 地址</dt>
            <dd>
              <code>{android.serial}</code>
            </dd>
          </div>
          <div>
            <dt>设备型号与系统</dt>
            <dd>
              {[
                android.model || '未读取型号',
                android.androidVersion ? `Android ${android.androidVersion}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </dd>
          </div>
          <div>
            <dt>屏幕状态</dt>
            <dd>
              {online
                ? screenStateLabel(screenState)
                : android.state === 'unauthorized'
                  ? '需在手机端授权后读取'
                  : '设备当前离线'}
            </dd>
          </div>
        </dl>
      </section>

      <section className="hosts-card">
        <div className="hosts-line">
          <h2>
            AI 协同与权限边界
            <small>轻量模式 · 沿用 Studio 统一权限</small>
          </h2>
        </div>
        <p className="hosts-muted" style={{ marginTop: 8 }}>
          {isActive
            ? '这台手机已设为当前全局活跃设备。右侧对话按 Studio 当前权限档位（自动 / 完全访问 / 严格）统一审批并调用真机工具。'
            : '当前未激活为全局活跃设备。设为活跃后右侧对话即可直接协同操作，不新增模块私有权限白名单。'}
        </p>
        <p className="hosts-muted" style={{ marginBottom: 0 }}>
          设备列表与活跃投屏状态与「我的公司 → 手机管理」实时共用；业务 App
          与全局账号的绑定仍保留在「我的公司」，不混入主机目录。
        </p>
      </section>

      <section className="hosts-card">
        <div className="hosts-line">
          <h2>
            ADB Shell 终端命令
            <small>复用本地 PTY · 跨主机/跨项目后台保活</small>
          </h2>
          <div className="hosts-buttons" style={{ marginLeft: 'auto' }}>
            <button
              type="button"
              className="hosts-btn"
              onClick={() =>
                run(async () => {
                  await copyTextToClipboard(shellCommand)
                  toast('已复制 ADB Shell 命令', 'success')
                })
              }
            >
              复制命令
            </button>
            <button
              type="button"
              className="hosts-btn"
              disabled={busy || !online}
              onClick={() => run(() => openHostTerminal(entry.id, entry.name))}
            >
              + 新建终端 Tab
            </button>
          </div>
        </div>
        <div className="hosts-command">
          <code>{shellCommand}</code>
        </div>
      </section>
    </>
  )
}

export { hostErrorText }
