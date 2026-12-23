import { executeTtsCommand } from './tts-commands'
import type { TtsSnapshot } from '@shared/local-tts'
import type { CommandContext } from '../context-actions/context-target'
import { controlTts, useTtsStore } from './tts-controller'

export function TtsIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <path d="M11 4 5 9H2v6h3l6 5V4Z" />
      <path d="M15 8a6 6 0 0 1 0 8M18 4a11 11 0 0 1 0 16" />
    </svg>
  )
}

type MessageTarget = Extract<CommandContext['target'], { kind: 'message' }>

export function messageTtsAction(snapshot: TtsSnapshot | null, target: MessageTarget) {
  const source = snapshot?.source
  if (
    !snapshot?.sessionId ||
    source?.kind !== 'message' ||
    source.selection ||
    source.workspaceKey !== target.workspaceKey ||
    source.conversationId !== target.conversationId ||
    source.messageId !== target.messageId ||
    !['loading', 'generating', 'ready', 'playing', 'paused'].includes(snapshot.phase)
  )
    return 'read'
  return snapshot.wantPlaying ? 'pause' : 'resume'
}

export function TtsButton({
  target,
  text,
}: {
  target: MessageTarget
  text: string
}): React.ReactElement {
  const action = useTtsStore(({ snapshot }) => messageTtsAction(snapshot, target))
  const title = { read: '朗读此消息', pause: '暂停朗读', resume: '继续朗读' }[action]
  const handleClick = () => {
    // A different message may have taken over since the last render.
    const current = messageTtsAction(useTtsStore.getState().snapshot, target)
    if (current !== 'read') return void controlTts(current)
    void executeTtsCommand('tts.read', { source: 'toolbar', target, inputValue: text })
  }
  return (
    <button
      type="button"
      className="tts-source-button"
      data-tts-action={action}
      title={title}
      aria-label={title}
      onMouseDown={(event) => event.preventDefault()}
      onClick={handleClick}
    >
      {action === 'read' ? (
        <TtsIcon />
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d={action === 'pause' ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M6 3v18l14-9z'} />
        </svg>
      )}
    </button>
  )
}
