/** 极短提示音不显示；停声后稍等再移除，避免曲目间隙闪烁。 */
export const AUDIO_SHOW_DELAY_MS = 400
export const AUDIO_HIDE_DELAY_MS = 2_000

interface Activity {
  audible: boolean
  playing: boolean
  timer?: ReturnType<typeof setTimeout>
}

/** 将 Chromium 的瞬时发声事件收敛为稳定的「正在播放」状态。只记录 tabId，不持有网页。 */
export class BrowserAudioActivity {
  private readonly tabs = new Map<string, Activity>()

  constructor(private readonly onChanged: () => void) {}

  update(tabId: string, audible: boolean): void {
    const activity = this.tabs.get(tabId) ?? { audible: false, playing: false }
    if (activity.audible === audible) return
    activity.audible = audible
    this.tabs.set(tabId, activity)
    clearTimeout(activity.timer)
    if (activity.playing === audible) return
    activity.timer = setTimeout(
      () => {
        if (audible) activity.playing = true
        else this.tabs.delete(tabId)
        this.onChanged()
      },
      audible ? AUDIO_SHOW_DELAY_MS : AUDIO_HIDE_DELAY_MS,
    )
    activity.timer.unref?.()
  }

  isPlaying(tabId: string): boolean {
    return this.tabs.get(tabId)?.playing ?? false
  }

  remove(tabId: string): void {
    clearTimeout(this.tabs.get(tabId)?.timer)
    this.tabs.delete(tabId)
  }
}
