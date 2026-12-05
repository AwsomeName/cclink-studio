import {
  agentPanelChannels,
  showChannel,
  showSessionChannel,
  useActiveChannelId,
} from './agent-panel-channels'

/**
 * 会话 | Bot in the top bar's right end (docs/design/right-channel-switch-2026-12-05): which
 * conversations the right panel shows. `reveal` opens the panel first when it is folded away.
 */
export function AgentChannelSwitch({
  reveal,
  othersWaiting,
}: {
  reveal: () => void
  othersWaiting: boolean
}): React.ReactElement | null {
  const channelId = useActiveChannelId()
  const channels = agentPanelChannels()
  // The registry is filled at module load and never shrinks, so the hook count is stable.
  const badges = channels.map((channel) => channel.useBadge())
  if (!channels.length) return null
  return (
    <div className="agent-channel-switch" role="group" aria-label="对话类型">
      <button
        type="button"
        aria-pressed={channelId === null}
        data-agent-channel-button="session"
        onClick={() => {
          reveal()
          showSessionChannel()
        }}
        title={othersWaiting && channelId ? '本项目有会话在等确认或在运行' : '本项目的会话'}
      >
        会话
        {othersWaiting && channelId !== null && (
          <i className="agent-channel-dot" aria-label="有会话在等确认或在运行" />
        )}
      </button>
      {channels.map((channel, index) => {
        const badge = badges[index] ?? 0
        const on = channelId === channel.id
        return (
          <button
            type="button"
            key={channel.id}
            aria-pressed={on}
            data-agent-channel-button={channel.id}
            onClick={() => {
              reveal()
              showChannel(channel.id)
            }}
            title={badge ? channel.label + ' · ' + badge + ' 件卡住等你' : channel.label}
          >
            {channel.label}
            {!on && badge > 0 && (
              <span className="agent-channel-badge" aria-label={badge + ' 件卡住等你'}>
                {badge > 99 ? '99+' : badge}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
