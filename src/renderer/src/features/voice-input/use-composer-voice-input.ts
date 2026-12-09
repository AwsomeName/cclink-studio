import { useCallback, useEffect, useId, useMemo, useRef, type RefObject } from 'react'
import { joinInsertion } from '@shared/voice-input-text'
import {
  registerVoiceInputTarget,
  releaseVoiceOwner,
  toggleVoiceInput,
  touchVoiceInputTarget,
  useVoiceInputStore,
  type VoiceInputSink,
} from './voice-input-controller'

export interface VoiceTextareaModel {
  onChange(value: string): void
  maxLength?: number
}

/**
 * 把一句识别结果插到文本框的光标处（有选区则替换选区），返回是否插入、是否因字数上限被截断。
 * 以 DOM 里的当前值为准：同一批里连续插入两句时，React 状态可能还没重新渲染。
 */
export function insertIntoTextarea(
  textarea: HTMLTextAreaElement | null,
  text: string,
  model: VoiceTextareaModel,
): { inserted: boolean; truncated: boolean } {
  if (!textarea || !textarea.isConnected) return { inserted: false, truncated: false }
  const value = textarea.value
  const start = textarea.selectionStart ?? value.length
  const end = textarea.selectionEnd ?? start
  let piece = joinInsertion(value.slice(0, start), text, value.slice(end))
  let truncated = false
  if (model.maxLength && model.maxLength > 0) {
    const room = model.maxLength - (value.length - (end - start))
    if (piece.length > room) {
      piece = piece.slice(0, Math.max(0, room))
      truncated = true
    }
  }
  if (!piece) return { inserted: true, truncated }
  const next = value.slice(0, start) + piece + value.slice(end)
  const caret = start + piece.length
  if (
    textarea.ownerDocument.activeElement === textarea &&
    typeof textarea.ownerDocument.execCommand === 'function'
  ) {
    // 走浏览器原生编辑：一次 ⌘Z 就能撤回这一句。
    textarea.setSelectionRange(start, end)
    const ok = textarea.ownerDocument.execCommand('insertText', false, piece)
    if (ok && textarea.value === next) return { inserted: true, truncated }
  }
  // 焦点不在文本框（用户正在看别的地方）：不抢焦点，直接改值并保持光标位置。
  textarea.value = next
  textarea.setSelectionRange(caret, caret)
  model.onChange(next)
  return { inserted: true, truncated }
}

/** 给一个输入框接上语音输入：返回麦克风按钮所需的 owner、是否录音中和切换函数。 */
export function useComposerVoiceInput(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  model: VoiceTextareaModel,
  enabled = true,
): { owner: string; active: boolean; toggle(): void } {
  const owner = useId()
  const modelRef = useRef(model)
  modelRef.current = model
  const active = useVoiceInputStore((state) => state.owner === owner && state.phase !== 'idle')
  const sink = useMemo<VoiceInputSink>(
    () => ({ insert: (text) => insertIntoTextarea(textareaRef.current, text, modelRef.current) }),
    [textareaRef],
  )
  useEffect(() => {
    if (!enabled) return
    const unregister = registerVoiceInputTarget({
      owner,
      sink,
      available: () => {
        const textarea = textareaRef.current
        return Boolean(textarea?.isConnected && !textarea.disabled && textarea.offsetParent)
      },
      focused: () => {
        const textarea = textareaRef.current
        return Boolean(textarea && textarea.ownerDocument.activeElement === textarea)
      },
      focus: () => textareaRef.current?.focus(),
    })
    const textarea = textareaRef.current
    const onFocus = (): void => touchVoiceInputTarget(owner)
    textarea?.addEventListener('focus', onFocus)
    if (textarea && textarea.ownerDocument.activeElement === textarea) onFocus()
    return () => {
      textarea?.removeEventListener('focus', onFocus)
      unregister()
      releaseVoiceOwner(owner)
    }
  }, [enabled, owner, sink, textareaRef])
  const toggle = useCallback(() => {
    const textarea = textareaRef.current
    // 点按钮开始时把焦点还给文本框：恢复用户原来的光标，后续插入可以撤销。
    if (textarea && textarea.ownerDocument.activeElement !== textarea) textarea.focus()
    touchVoiceInputTarget(owner)
    void toggleVoiceInput(owner, sink)
  }, [owner, sink, textareaRef])
  return { owner, active, toggle }
}
