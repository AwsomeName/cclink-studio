import type { AgentCapabilityStatus } from '@shared/agent-protocol'
import type { AndroidDiagnostics } from '@shared/ipc/android'

const ANDROID_CAPABILITIES = new Set(['android', 'agent-device'])

/**
 * 采集 Android 真机连接诊断：adb 二进制 → adb server → 设备列表 → Studio 绑定 → Agent 能力。
 * 能力状态单独容错，主链路失败时仍保留已拿到的部分。
 */
export async function collectAndroidDiagnostic(): Promise<string> {
  const [diagnostics, capabilities] = await Promise.all([
    window.cclinkStudio.android.getDiagnostics(),
    window.cclinkStudio.agent.getCapabilities().catch((error: unknown) => error),
  ])
  return formatAndroidDiagnostic(diagnostics, capabilities)
}

export function formatAndroidDiagnostic(
  diagnostics: AndroidDiagnostics,
  capabilities: AgentCapabilityStatus[] | unknown,
): string {
  const lines = [`- 结论：${summarize(diagnostics)}`]

  lines.push(
    diagnostics.adbPath
      ? `- adb：${diagnostics.adbPath}`
      : `- adb：未找到（${diagnostics.adbPathError ?? '未知原因'}）`,
  )
  lines.push(
    diagnostics.serverReachable
      ? '- adb server：可连接'
      : `- adb server：不可连接（${diagnostics.serverError ?? '未知原因'}）`,
  )

  if (diagnostics.devices.length === 0) {
    lines.push('- 检测到的设备：无')
  } else {
    lines.push(`- 检测到的设备：${diagnostics.devices.length}`)
    lines.push(
      ...diagnostics.devices.map((device) => `  - ${maskSerial(device.serial)} · ${device.state}`),
    )
  }

  lines.push(
    `- Studio 已绑定设备：${diagnostics.boundSerial ? maskSerial(diagnostics.boundSerial) : '无'}`,
    `- 活跃设备：${
      diagnostics.activeSerial
        ? `${maskSerial(diagnostics.activeSerial)} · ${diagnostics.activeSource ?? '未知来源'}`
        : '无'
    }`,
  )

  if (Array.isArray(capabilities)) {
    const relevant = (capabilities as AgentCapabilityStatus[]).filter((item) =>
      ANDROID_CAPABILITIES.has(item.name),
    )
    lines.push('- Agent 能力（Claude/Codex 共用同一组 Studio MCP 工具）：')
    if (relevant.length === 0) lines.push('  - 未上报')
    for (const item of relevant) {
      lines.push(`  - ${item.label}：${item.state}${item.reason ? ` · ${item.reason}` : ''}`)
    }
  } else {
    lines.push(`- Agent 能力：采集失败（${formatError(capabilities)}）`)
  }

  if (!diagnostics.adbPath) {
    lines.push('- adb 搜索位置：')
    lines.push(...diagnostics.searchedPaths.map((path) => `  - ${path}`))
  }

  return lines.join('\n')
}

function summarize(diagnostics: AndroidDiagnostics): string {
  if (!diagnostics.adbPath) {
    return '本机未找到 adb，Studio 无法发现任何 Android 设备，Agent 的 Android 工具都会失败'
  }
  if (!diagnostics.serverReachable) return 'adb 已找到，但 adb server 无法连接'
  if (diagnostics.devices.length === 0) {
    return 'adb 正常，但没有检测到设备（检查数据线、USB 调试或 Wi-Fi ADB 配对）'
  }
  if (diagnostics.devices.every((device) => device.state !== 'device')) {
    const states = [...new Set(diagnostics.devices.map((device) => device.state))].join('/')
    return `检测到设备但不可用（${states}），unauthorized 需在手机上允许此电脑调试`
  }
  if (diagnostics.activeSource !== 'physical' || !diagnostics.activeSerial) {
    return '检测到可用设备，但尚未在 Studio 中连接'
  }
  return '真机已连接'
}

/** serial 只保留首尾，足够区分 USB/Wi-Fi 设备，不在诊断里留完整硬件序列号 */
function maskSerial(serial: string): string {
  if (serial.length <= 6) return serial
  return `${serial.slice(0, 4)}…${serial.slice(-2)}`
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
