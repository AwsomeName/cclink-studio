import type { AgentConversationConfigurationEvent } from '@shared/agent-role'
import type { AgentMessage } from '../../types'

type TimelineItem =
  | { kind: 'message'; timestamp: number; value: AgentMessage }
  | { kind: 'configuration'; timestamp: number; value: AgentConversationConfigurationEvent }

export function buildAgentConversationTimeline(
  messages: AgentMessage[],
  events: AgentConversationConfigurationEvent[],
): TimelineItem[] {
  return [
    ...messages.map(
      (value): TimelineItem => ({ kind: 'message', timestamp: value.timestamp, value }),
    ),
    ...events.map(
      (value): TimelineItem => ({ kind: 'configuration', timestamp: value.timestamp, value }),
    ),
  ].sort((left, right) => left.timestamp - right.timestamp)
}
