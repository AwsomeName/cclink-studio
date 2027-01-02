import { it, expect } from 'vitest'
import { fileCapabilityBinding } from './file-capability-binding'
import { usesOrdinaryLocalTools, usesAutomaticMessageContext } from './agent-run-plan'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import { localWorkspaceRef } from '../../shared/workspace-ref'
for (const prefix of ['design', 'circuit', 'board', 'video', 'document']) {
  it(
    prefix +
      ' uses ordinary interactive grant selection and receives guidance without scoped tool policy',
    async () => {
      const id = prefix + '-' + 'f'.repeat(64)
      const run = await fileCapabilityBinding().prepareRun({
        workspacePath: '/project',
        conversationId: id,
        runId: 'one',
      })
      expect(run?.kind).toBe('capability')
      expect(run).not.toHaveProperty('policy')
      expect(run?.contextText).toContain(
        prefix === 'circuit'
          ? 'schematic_edit'
          : prefix === 'design'
            ? 'cad_run_script'
            : prefix === 'board'
              ? 'hardware_inspect'
              : prefix === 'video'
                ? 'video_update_storyboard'
                : '默认只修改当前打开的文稿',
      )
      expect(ordinaryAgentChat(id)).toBe(true)
      expect(ordinaryAgentChat(id + 'x')).toBe(false)
      const context = {
        workspaceRef: localWorkspaceRef('/project'),
        interactiveLocalMessage: true as const,
      }
      expect(usesOrdinaryLocalTools(id, context)).toBe(true)
      expect(usesOrdinaryLocalTools(id, { ...context, disableBuiltinTools: true })).toBe(false)
      expect(usesAutomaticMessageContext(id, context, false)).toBe(false)
    },
  )
}
