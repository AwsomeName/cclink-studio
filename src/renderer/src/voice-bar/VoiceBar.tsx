import type { VoiceBarApi, VoiceBarSnapshot } from '@shared/voice-bar'
import { IconVoiceGrip, IconVoiceSpeaker, IconMic, IconClose } from '../components/common/Icons'

export function VoiceBar({
  state,
  command,
}: {
  state: VoiceBarSnapshot
  command: VoiceBarApi['command']
}) {
  const muted = state.mode === 'quiet'
  const muteLabel = muted ? '取消静音' : '静音待命'
  const drag = (stage: 'start' | 'move' | 'end' | 'cancel') => void command({ type: 'drag', stage })
  const talk = () => void command({ type: 'talk' })
  return (
    <section
      aria-label="浮动语音控制栏"
      className={'voice-bar ' + state.size}
      onPointerUp={(event) => {
        if (event.target instanceof Element && !event.target.closest('button'))
          void command({ type: 'return-focus' })
      }}
    >
      <button
        className="vb-grip"
        aria-label="拖动握把"
        title="按住拖动，双击归位居中"
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return
          event.currentTarget.setPointerCapture(event.pointerId)
          drag('start')
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) drag('move')
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
            drag('end')
          }
        }}
        onPointerCancel={() => drag('cancel')}
        onClick={(event) => {
          if (event.detail === 0) talk()
        }}
      >
        <IconVoiceGrip size={13} />
      </button>
      <button className="vb-mic" aria-label="麦克风" title="语音识别尚未开放" onClick={talk}>
        <IconMic size={14} />
      </button>
      <div className="vb-main" role="status">
        <strong>{muted ? '静音待命' : '语音'}</strong>
        <span className={state.line ? 'vb-hint' : 'vb-standby'} title={state.line ?? undefined}>
          {state.line ?? '待命'}
        </span>
      </div>
      <button
        className="vb-mute"
        aria-label={muteLabel}
        aria-pressed={muted}
        title={muteLabel}
        onClick={() => void command({ type: 'set-mode', mode: muted ? 'announce' : 'quiet' })}
      >
        <IconVoiceSpeaker muted={muted} size={14} />
      </button>
      <button
        className="vb-close"
        aria-label="关闭语音"
        title="关闭语音"
        onClick={() => void command({ type: 'set-mode', mode: 'off' })}
      >
        <IconClose size={13} />
      </button>
    </section>
  )
}
