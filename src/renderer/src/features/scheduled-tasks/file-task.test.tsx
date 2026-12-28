// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { createFileContextCommands } from '../context-actions/domains/file-context-actions'
import { getScheduledTaskDraft } from './scheduled-task-draft-registry'
import { useScheduledTaskStore } from './scheduled-task-store'
import { ScheduledTaskTab } from './ScheduledTaskTab'

it.each([false, true])(
  'uses the inspected activation (%s) for ordinary save before the list returns',
  async (enabled) => {
    const path = '/workspace'
    const name = '检查.longterm.md'
    const target = {
      kind: 'file',
      workspaceKey: path,
      path: path + '/' + name,
      name,
      fileType: 'file',
    } as const
    const content =
      '---\ncclink: longterm/1\nid: 8b30a1e2-1f6b-4c1a-9a51-6f3f2a0c9d11\ntitle: 检查\nduty: 核对样本\nresources: [{path: 样本, access: read}]\nschedule: {kind: daily, time: "11:00", timezone: UTC}\nscheduled_task: task-1\ncreated: 2026-01-01\n---\n'
    const workspaceRef = { kind: 'local', path } as const
    const task: ScheduledTaskSnapshot = {
      definition: {
        schemaVersion: 2,
        workspaceRef,
        executionDigest: 'digest',
        createdAt: 1,
        updatedAt: 2,
        id: 'task-1',
        source: 'shared',
        revision: 1,
        title: '检查',
        instruction: '核对样本',
        schedule: { kind: 'daily', time: '11:00', timezone: 'UTC' },
        resources: [{ kind: 'workspace' }],
        outputPolicy: { directory: '结果', fileNameTemplate: 'file.md', mode: 'create-only' },
      },
      activation: {
        taskId: 'task-1',
        workspaceRef,
        workspaceId: 'project',
        enabled,
        confirmedTaskRevision: 1,
        confirmedExecutionDigest: 'digest',
        suspensionReason: null,
        catchUpPolicy: { mode: 'latest-within-window', windowMinutes: 30 },
        lastEvaluatedAt: null,
        nextRunAt: null,
      },
    }
    const stale = { ...task, activation: { ...task.activation, enabled: !enabled } }
    const result = { success: true, tasks: [task] }
    const save = vi.fn().mockResolvedValue({ success: true, task })
    const list = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue(result)
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('cclinkStudio', {
      fs: { readFile: async () => ({ content }) },
      git: { getSnapshot: async () => ({ availability: 'unavailable' }) },
      scheduledTasks: {
        inspect: async () => result,
        list,
        listRuns: async () => ({ success: true, runs: [] }),
        onChanged: () => () => {},
        save,
      },
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: workspaceRef })
    useFsStore.setState({ workspacePath: path, tree: [{ name, path: target.path, type: 'file' }] })
    useScheduledTaskStore.setState({ tasksByWorkspace: { [path]: [stale], '/other': [stale] } })
    const root = createRoot(document.createElement('div'))
    try {
      const command = createFileContextCommands().find((c) => c.id === 'fileTree.scheduledTask')!
      await command.action({ source: 'context-menu', target })
      const tab = useTabStore.getState().getActiveTab()!
      await act(async () => root.render(<ScheduledTaskTab tab={tab} />))
      expect(list).toHaveBeenCalledOnce()
      await act(async () => {
        await getScheduledTaskDraft(tab.id)!.save()
      })
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 'task-1', enable: enabled, expectedEnabled: enabled }),
      )
      expect(useScheduledTaskStore.getState().tasksByWorkspace['/other']).toEqual([stale])
    } finally {
      act(() => root.unmount())
      useTabStore.setState(useTabStore.getInitialState(), true)
      useScheduledTaskStore.setState(useScheduledTaskStore.getInitialState(), true)
      useFsStore.setState(useFsStore.getInitialState(), true)
      useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
      vi.unstubAllGlobals()
    }
  },
)
