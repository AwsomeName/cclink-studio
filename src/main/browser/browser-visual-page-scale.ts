import { canBorrowViewDebugger, serializeDebuggerAccess } from './browser-debugger-access'
import { onDemandAutomation } from '../playwright/browser-automation-mode'

interface DevToolsDebuggerClient {
  once?(event: 'detach', callback: () => void): unknown
  removeListener?(event: 'detach', callback: () => void): unknown
  isAttached(): boolean
  attach(protocolVersion?: string): void
  detach(): void
  sendCommand(method: string, commandParams?: unknown): Promise<unknown>
}

export interface VisualPageScaleResetResult {
  before: number | null
  after: number | null
}

function readScale(result: unknown): number | null {
  if (!result || typeof result !== 'object') return null
  const value = (result as { result?: { value?: unknown } }).result?.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

async function readVisualPageScale(client: DevToolsDebuggerClient): Promise<number | null> {
  return readScale(
    await client.sendCommand('Runtime.evaluate', {
      expression: 'globalThis.visualViewport?.scale ?? 1',
      returnByValue: true,
    }),
  )
}

async function performReset(client: DevToolsDebuggerClient): Promise<VisualPageScaleResetResult> {
  const attachedHere = !client.isAttached()
  if (!attachedHere && onDemandAutomation && !canBorrowViewDebugger(client))
    throw new Error('当前页面调试器已被占用')
  if (attachedHere) client.attach('1.3')
  let lost = false
  const onDetach = () => {
    lost = true
  }
  client.once?.('detach', onDetach)
  const check = () => {
    if (lost || (!attachedHere && onDemandAutomation && !canBorrowViewDebugger(client)))
      throw new Error('调试会话已变化')
  }
  try {
    const before = await readVisualPageScale(client)
    check()
    await client.sendCommand('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
    check()
    const after = await readVisualPageScale(client)
    check()
    return { before, after }
  } finally {
    client.removeListener?.('detach', onDetach)
    if (attachedHere && !lost && client.isAttached()) client.detach()
  }
}

/**
 * Electron page zoom and Chromium visual/pinch zoom are independent. Serialize CDP resets per
 * WebContents so overlapping activation/bounds requests cannot race debugger attach/detach.
 */
export function resetVisualPageScale(
  client: DevToolsDebuggerClient,
): Promise<VisualPageScaleResetResult> {
  return serializeDebuggerAccess(client, async () => {
    const borrowed = canBorrowViewDebugger(client)
    try {
      return await performReset(client)
    } catch (error) {
      // Release can interrupt a native reset borrowed from a task. Only finish
      // this idempotent reset if the debugger is free. Never reconnect the task.
      if (!borrowed || client.isAttached()) throw error
      return performReset(client)
    }
  })
}
