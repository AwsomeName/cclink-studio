import type { Page } from 'playwright-core'
import { isJuejinSettingsEntry, JUEJIN_SETTINGS_ENTRY } from './juejin-settings-entry'
import type { PublishingPlatformId } from './publishing-page-types'

export interface LiveActivationControl {
  label: string
  type: string
  role: string
}

/**
 * Exact full-text labels for final publish/submit controls.
 * Never use substring matching (e.g. includes('发布')), which would falsely block "发布设置".
 */
const FINAL_PUBLISH_CONTROL_LABELS = new Set([
  '发布',
  '发送',
  '立即发布',
  '发布文章',
  '发布动态',
  '发布笔记',
  '发布微头条',
  '发布微博',
  '发布内容',
  '确定并发布',
  '确认并发布',
  '确认发布',
  '确认并发送',
  '提交发布',
  '提交',
])

export function isControlActivationAction(
  actionType: string,
  params: Record<string, unknown>,
): boolean {
  if (actionType === 'click') return true
  if (actionType === 'press' || actionType === 'pressKey') return params.key === 'Enter'
  return false
}

export function normalizeControlLabel(raw: string): string {
  return raw
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function isFinalPublishControl(control: LiveActivationControl): boolean {
  const normalized = normalizeControlLabel(control.label)
  if (FINAL_PUBLISH_CONTROL_LABELS.has(normalized)) return true
  // Submit-type button/input with empty label still carries explicit submit semantics.
  if (control.type === 'submit' && !normalized) return true
  return false
}

export type LiveControlReadResult =
  | { ok: true; control: LiveActivationControl }
  | { ok: false; reason: string }

/**
 * Reads the live target control from the page independently of adapter labels.
 * All evaluate callbacks are strictly self-contained (zero outer lexical captures).
 */
export async function readLiveActivationControl(
  page: Page,
  actionType: string,
  params: Record<string, unknown>,
  overrideControl?: LiveActivationControl,
): Promise<LiveControlReadResult> {
  const selector = String(params.selector ?? '').trim()
  try {
    if (overrideControl) {
      return { ok: true, control: overrideControl }
    }
    if (actionType === 'pressKey') {
      const control = await page.evaluate(() => {
        const active = document.activeElement
        if (!(active instanceof Element)) return null
        const target = active.closest('button, input, a, [role="button"]') ?? active
        const tag = target.tagName.toLowerCase()
        const inputType = String(target.getAttribute('type') || '').toLowerCase()
        const isTextInput =
          tag === 'textarea' ||
          (tag === 'input' && !['submit', 'button', 'reset', 'image'].includes(inputType)) ||
          target.getAttribute('contenteditable') === 'true'
        if (isTextInput) {
          return { label: '', type: inputType || 'text', role: 'textbox' }
        }
        return {
          label: String(
            target.getAttribute('value') ||
              target.getAttribute('aria-label') ||
              target.textContent ||
              '',
          ).trim(),
          type: inputType,
          role: String(target.getAttribute('role') || '').toLowerCase(),
        }
      })
      if (!control) {
        return { ok: false, reason: '宿主无法读取当前焦点控件，拒绝派发' }
      }
      return { ok: true, control }
    }

    if (!selector) {
      return { ok: false, reason: '文章发布动作缺少明确控件选择器' }
    }

    const locator = page.locator(selector)
    if ((await locator.count()) !== 1 || !(await locator.isVisible())) {
      return { ok: false, reason: '文章发布动作的目标控件不是唯一可见元素' }
    }
    const control = await locator.evaluate((element) => {
      const target = element.closest('button, input, a, [role="button"]') ?? element
      const tag = target.tagName.toLowerCase()
      const inputType = String(target.getAttribute('type') || '').toLowerCase()
      const isTextInput =
        tag === 'textarea' ||
        (tag === 'input' && !['submit', 'button', 'reset', 'image'].includes(inputType)) ||
        target.getAttribute('contenteditable') === 'true'
      if (isTextInput) {
        return { label: '', type: inputType || 'text', role: 'textbox' }
      }
      return {
        label: String(
          target.getAttribute('value') ||
            target.getAttribute('aria-label') ||
            target.textContent ||
            '',
        ).trim(),
        type: inputType,
        role: String(target.getAttribute('role') || '').toLowerCase(),
      }
    })
    if (!control) {
      return { ok: false, reason: '宿主无法读取目标控件，拒绝派发' }
    }
    return { ok: true, control }
  } catch {
    return { ok: false, reason: '文章发布宿主无法读取当前控件' }
  }
}

/**
 * Host-owned exception table for controls whose visible text matches a final-action label
 * but are independently verified by the host to only open a settings panel.
 * Adapter packs cannot register or extend entries here.
 */
export async function isHostPublishControlException(input: {
  adapterId: PublishingPlatformId
  actionType: string
  selector: string
  page: Page
}): Promise<boolean> {
  if (
    input.adapterId === 'juejin' &&
    input.actionType === 'click' &&
    input.selector === JUEJIN_SETTINGS_ENTRY
  ) {
    return await isJuejinSettingsEntry(input.page, input.actionType, input.selector)
  }
  return false
}

export type HostPublishControlVerification =
  | { kind: 'not-applicable' }
  | { kind: 'pass'; control: LiveActivationControl; finalPublish: boolean }
  | { kind: 'host-exception'; control: LiveActivationControl }
  | { kind: 'reject'; reason: string }

/**
 * Independent host gate executed before any early-allow branch in classifyActionDecision
 * and re-executed right before dispatch.
 */
export async function verifyHostPublishControl(input: {
  adapterId: PublishingPlatformId
  currentStepId?: string
  semanticControl: 'publish' | 'save-draft' | null
  actionType: string
  params: Record<string, unknown>
  page: Page
  overrideControl?: LiveActivationControl
}): Promise<HostPublishControlVerification> {
  if (!isControlActivationAction(input.actionType, input.params)) {
    return { kind: 'not-applicable' }
  }

  const read = await readLiveActivationControl(
    input.page,
    input.actionType,
    input.params,
    input.overrideControl,
  )
  if (!read.ok) {
    return { kind: 'reject', reason: read.reason }
  }

  const finalPublish = isFinalPublishControl(read.control)
  if (!finalPublish) {
    return { kind: 'pass', control: read.control, finalPublish: false }
  }

  if (input.semanticControl === 'publish' && input.currentStepId === 'publish') {
    return { kind: 'pass', control: read.control, finalPublish: true }
  }

  const selector = String(input.params.selector ?? '').trim()
  if (
    await isHostPublishControlException({
      adapterId: input.adapterId,
      actionType: input.actionType,
      selector,
      page: input.page,
    })
  ) {
    return { kind: 'host-exception', control: read.control }
  }

  if (input.semanticControl === 'publish' && input.currentStepId !== 'publish') {
    return { kind: 'reject', reason: '发布控件与当前文章发布检查点不一致' }
  }

  const labelText = normalizeControlLabel(read.control.label) || read.control.type
  return {
    kind: 'reject',
    reason: `宿主独立复核拦截：目标控件「${labelText}」具有最终发布/提交语义，但未被标为 publish，禁止绕过发布账本`,
  }
}
