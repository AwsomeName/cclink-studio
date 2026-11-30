import { useState } from 'react'
import {
  audioSheet,
  u9Symbol,
  type AudioChannel,
  type AudioStop,
  type SheetBox,
} from './altium-audio-lesson'

function rect([left, bottom, right, top]: SheetBox) {
  return { x: left, y: bottom, width: right - left, height: top - bottom }
}

export function AudioOverlay({
  stop,
  transform,
  onSelect,
  onJump,
}: {
  stop?: AudioStop
  transform: string
  onSelect: () => void
  onJump: () => void
}): React.ReactElement {
  const target = stop ? stop.jump : u9Symbol
  const activate = stop ? onJump : onSelect
  return (
    <svg
      className="altium-audio-overlay"
      viewBox={`0 0 ${audioSheet.width} ${audioSheet.height}`}
      style={{ transform }}
      aria-label="音频原理图定位"
    >
      <g transform={`translate(${audioSheet.originX} ${audioSheet.originY}) scale(1 -1)`}>
        {stop?.wires?.map((points) => (
          <polyline key={points} points={points} className="audio-wire" />
        ))}
        {stop?.marks.map((box) => (
          <rect key={box.join(',')} {...rect(box)} className="audio-mark" />
        ))}
        {target && (
          <rect
            {...rect(target)}
            className="audio-target"
            role="button"
            tabIndex={0}
            aria-label={stop ? '在原图跟随同名网络' : '在原图选中 U9'}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={activate}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                event.stopPropagation()
                activate()
              }
            }}
          >
            <title>{stop ? '跟随这个网络标签' : '读懂 U9 · CS4344'}</title>
          </rect>
        )}
      </g>
    </svg>
  )
}

export function AudioGuidePanel({
  stop,
  index,
  count,
  channel,
  onChannel,
  onNext,
  onBack,
  onClose,
}: {
  stop: AudioStop
  index: number
  count: number
  channel: AudioChannel
  onChannel: (channel: AudioChannel) => void
  onNext: () => void
  onBack: () => void
  onClose: () => void
}): React.ReactElement {
  const [question, setQuestion] = useState('')
  const [hint, setHint] = useState('')
  return (
    <section className="altium-audio-panel" aria-label="U9 原图导读">
      <div className="altium-audio-heading">
        <span>
          U9 原图导读 · {index + 1} / {count}
        </span>
        <div role="group" aria-label="选择声道">
          {(['left', 'right'] as const).map((side) => (
            <button key={side} aria-pressed={side === channel} onClick={() => onChannel(side)}>
              {side === 'left' ? '左声道' : '右声道'}
            </button>
          ))}
        </div>
        <button type="button" onClick={onClose}>
          结束导读
        </button>
      </div>
      <div aria-live="polite">
        <strong>{stop.title}</strong>
        <p>{stop.explanation}</p>
      </div>
      <div className="altium-audio-actions">
        {index > 0 && (
          <button type="button" onClick={onBack}>
            上一步
          </button>
        )}
        {stop.next && (
          <button className="audio-primary" type="button" onClick={onNext}>
            {stop.next}
          </button>
        )}
        {index === 0 && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              const q = question.trim()
              if (!q) return
              if (/接下来|去[了向往哪]|到哪|流向|往哪|接到哪|下一[步站]/.test(q)) {
                if (q.includes('右声道')) onChannel('right')
                else if (q.includes('左声道')) onChannel('left')
                setHint('')
                setQuestion('')
                onNext()
              } else {
                setHint('本段可以追踪声音去向。试问“声音接下来去了哪里？”')
              }
            }}
          >
            <input
              aria-label="问 U9"
              value={question}
              maxLength={160}
              placeholder="问 U9 的声音去向…"
              onChange={(event) => {
                setQuestion(event.target.value)
                setHint('')
              }}
            />
            <button disabled={!question.trim()} type="submit">
              提问
            </button>
          </form>
        )}
      </div>
      {index === 0 && hint && <p role="status">{hint}</p>}
    </section>
  )
}
