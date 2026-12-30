import { localWorkspaceRef } from '@shared/workspace-ref'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import { useAgentStore } from '../../stores/agent-store'
import { usePanelBranches } from './conversation-branch'
import { createAgentConversationState } from './conversation-state'

afterEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState(), true)
})

it.each([undefined, 'repo/a'])(
  'resolves local origins and links within the same project source %s',
  (hubSource) => {
    const parent = createAgentConversationState('agent-1-source', {
      workspaceRef: localWorkspaceRef('/project'),
      hubSource,
    })
    parent.title = '原会话'
    parent.sessionId = 's1'
    parent.sessionCompatibilityFingerprint = 'fp'
    parent.messages[0]!.id = 'reply'
    parent.branchPoints = [{ messageId: 'reply', runId: 'r1' }]
    const child = {
      ...parent,
      id: 'agent-2-child',
      title: '分支',
      branch: { sourceId: parent.id, messageId: 'reply', initialTitle: '分支' },
    }
    const foreign = { ...child, id: 'agent-3-other', hubSource: 'repo/b' }
    useAgentStore.setState({
      conversations: { [parent.id]: parent, [child.id]: child, [foreign.id]: foreign },
    })
    function OriginProbe() {
      const local = usePanelBranches()(false)!
      expect(local.availability(parent.id, 'reply').ok).toBe(true)
      expect(local.row(parent.id, 'reply', 'side')?.children?.map((c) => c.id)).toEqual([child.id])
      expect(local.row(foreign.id, 'reply', 'side')?.origin?.title).toBeUndefined()
      return local.row(child.id, 'reply', 'center')?.origin?.title ?? null
    }
    expect(renderToStaticMarkup(createElement(OriginProbe))).toBe(parent.title)
  },
)
