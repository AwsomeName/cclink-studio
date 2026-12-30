import { useEffect } from 'react'
import { useCclinkStore } from '../../stores/cclink-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useToastStore } from '../../components/common/Toast'
import { observeVoiceBarLayout } from './voice-bar-layout'

export function VoiceBarHost() {
  const open = useSettingsStore((s) => s.settings.voiceBarMode !== 'off')
  const account = useCclinkStore((s) => s.session.user?.id)
  useEffect(() => {
    const api = window.cclinkStudio.voiceBar
    if (!api) return
    let active = true
    let last: string | null = null
    const off = api.onChanged(async () => {
      const snapshot = await api.getSnapshot().catch(() => null)
      if (!snapshot) return
      const { error } = snapshot
      if (!active || last === error) return
      last = error
      if (error)
        useToastStore
          .getState()
          .show(
            error === 'save'
              ? '语音控制栏设置或位置保存失败'
              : '语音控制栏加载失败，请关闭后重新打开',
            'error',
          )
    })
    return () => {
      active = false
      off()
    }
  }, [])
  useEffect(() => {
    if (!open) return
    const api = window.cclinkStudio.voiceBar
    if (!api) return
    let warned = false
    const stop = observeVoiceBarLayout(
      (report) =>
        void api.layout(report).catch(() => {
          if (!warned) useToastStore.getState().show('语音控制栏暂不可用', 'error')
          warned = true
        }),
    )
    return stop
  }, [open, account])
  useEffect(
    () => () => {
      void window.cclinkStudio.voiceBar?.layout(null).catch(() => {})
    },
    [],
  )
  return null
}
