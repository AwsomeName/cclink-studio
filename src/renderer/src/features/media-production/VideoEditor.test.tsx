// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { boundTabSendBlock, useBoundTab } from '../agent-conversations/bound-tab-context'
import { askVideoAgent } from './video-navigation'
import { createProjectConversation } from '../agent-conversations/project-conversations'
import { VideoCreationWorkspace } from './VideoCreationWorkspace'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaProject } from '@shared/media-production/media-project-types'
import { CURRENT_VERSION_ID } from '@shared/media-production/video-versions'
import { PromotionalVideoSidebar } from './PromotionalVideoSidebar'
import { VideoEditor } from './VideoEditor'

const WORKSPACE = '/workspace/ring-demo'
const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const ASSET_VIDEO_A = '33333333-3333-4333-8333-333333333333'
const ASSET_VIDEO_B = '44444444-4444-4444-8444-444444444444'
const SCENE_1 = '22222222-2222-4222-8222-222222222221'
const SCENE_2 = '22222222-2222-4222-8222-222222222222'

function createFixtureProject(): MediaProject {
  return {
    schemaVersion: 1,
    id: PROJECT_ID,
    workspaceRef: { kind: 'local', path: WORKSPACE },
    revision: 3,
    title: '蓝牙戒指60s演示',
    source: { path: `${WORKSPACE}/rec.mp4`, snapshot: '蓝牙戒指60s演示' },
    brief: {
      platform: 'bilibili',
      aspectRatio: '16:9',
      targetDurationSeconds: 20,
      brand: { primaryColor: '#3B82F6', callToAction: '' },
    },
    video: {
      kind: 'footage',
      platforms: ['bilibili'],
      mutedCopy: true,
      sourceSeconds: 120,
      selectedScene: 0,
      stage: 'edit',
      viewMode: 'video',
      activeVersionId: 'label:v3 · B站横屏',
      outline: {
        source: 'ai-inferred',
        goal: '60秒产品演示',
        chapters: [
          { id: 'ch-1', title: '第 1 幕 · 落板', summary: '输入继续', sceneIds: [SCENE_1] },
          { id: 'ch-2', title: '第 2 幕 · 走线', summary: '飞线收敛', sceneIds: [SCENE_2] },
        ],
      },
    },
    versions: [
      {
        id: 'ver-douyin',
        label: 'v3 · 抖音竖屏',
        platform: 'douyin',
        aspectRatio: '9:16',
        scenes: [
          {
            id: SCENE_1,
            order: 0,
            durationSeconds: 10,
            clip: { start: 0, locked: false, focus: 0.5 },
            narration: '竖屏开场',
            subtitle: '竖屏开场',
            visualDescription: '竖屏开场',
            searchTerms: [],
            generationPrompt: '',
            materialKind: 'workspace',
            assetId: ASSET_VIDEO_B,
          },
        ],
        settings: {
          kind: 'footage',
          platforms: ['douyin'],
          mutedCopy: true,
          sourceSeconds: 120,
          selectedScene: 0,
          stage: 'edit',
        },
      },
    ],
    scenes: [
      {
        id: SCENE_1,
        order: 0,
        durationSeconds: 10,
        clip: {
          start: 0,
          locked: false,
          focus: 0.5,
          cues: [{ at: 2, text: '落板 70 个元件', region: '工作区', checked: false }],
        },
        narration: '输入继续',
        subtitle: '输入继续',
        visualDescription: '落板',
        searchTerms: [],
        generationPrompt: '',
        materialKind: 'workspace',
        assetId: ASSET_VIDEO_A,
      },
      {
        id: SCENE_2,
        order: 1,
        durationSeconds: 10,
        clip: { start: 10, locked: false, focus: 0.5 },
        narration: '飞线收敛',
        subtitle: '飞线降至 57 条',
        visualDescription: '走线',
        searchTerms: [],
        generationPrompt: '',
        materialKind: 'workspace',
        assetId: ASSET_VIDEO_B,
      },
    ],
    assets: [
      {
        id: ASSET_VIDEO_A,
        kind: 'video',
        storage: 'reference',
        source: 'local-import',
        fileName: 'rec.mp4',
        path: `${WORKSPACE}/rec.mp4`,
        mimeType: 'video/mp4',
        sizeBytes: 1000,
        sha256: 'a'.repeat(64),
        provenance: {},
        addedAt: 1,
      },
      {
        id: ASSET_VIDEO_B,
        kind: 'video',
        storage: 'archived',
        source: 'local-import',
        fileName: 'ring-macro.mp4',
        path: `${WORKSPACE}/视频/蓝牙戒指/素材/ring.mp4`,
        mimeType: 'video/mp4',
        sizeBytes: 500,
        sha256: 'b'.repeat(64),
        provenance: {},
        addedAt: 2,
      },
    ],
    renderSettings: {
      logoAssetId: null,
      musicAssetId: null,
      musicVolume: 0.18,
      transition: 'cut',
    },
    createdAt: 1,
    updatedAt: 2,
  }
}

describe('VideoEditor & PromotionalVideoSidebar v2 workbench DOM integration', () => {
  let container: HTMLDivElement
  let root: Root
  const createTaskMock = vi.fn()
  const createProjectMock = vi.fn()

  beforeEach(() => {
    ;(globalThis as unknown as { React: typeof React }).React = React
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
    HTMLMediaElement.prototype.pause = vi.fn()
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined)
    // Minimal canvas context stub for jsdom WaveformCanvas
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext

    createTaskMock.mockReset().mockResolvedValue({
      success: true,
      task: {
        id: 'task-1',
        workspacePath: WORKSPACE,
        projectId: PROJECT_ID,
        projectRevision: 3,
        status: 'queued',
        step: 'validating',
        progress: 0,
        outputPath: `${WORKSPACE}/视频/蓝牙戒指/成片/out.mp4`,
        createdAt: 1,
        updatedAt: 1,
      },
    })
    createProjectMock.mockReset().mockResolvedValue({
      success: true,
      project: createFixtureProject(),
      location: {
        directory: `${WORKSPACE}/视频/新建视频`,
        relativeDirectory: '视频/新建视频',
        legacy: false,
      },
    })
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      mediaProjects: {
        list: vi.fn().mockResolvedValue({ success: true, projects: [] }),
        create: createProjectMock,
        preview: vi.fn().mockResolvedValue({ id: 'prev-1', url: 'blob:test' }),
        onChanged: vi.fn(() => () => {}),
      },
      mediaRender: {
        getRuntimeStatus: vi.fn().mockResolvedValue({
          success: true,
          runtime: { available: true, version: '7.0', source: 'system-path' },
        }),
        listTasks: vi.fn().mockResolvedValue({ success: true, tasks: [] }),
        createTask: createTaskMock,
      },
      fs: {
        renderFile: vi.fn().mockResolvedValue({ kind: 'text', content: '' }),
        openPath: vi.fn(),
      },
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  function stubTestIdentity() {
    // Only the controlled media IPC should settle outside the initial act().
    vi.stubGlobal('crypto', {
      randomUUID: () => webcrypto.randomUUID(),
      subtle: { digest: async () => new ArrayBuffer(32) },
    })
  }

  async function mountBoundProject() {
    stubTestIdentity()
    const project = createFixtureProject()
    const tab = {
      id: 'bound',
      title: project.title,
      type: 'media-production' as const,
      icon: '',
      workspaceRef: project.workspaceRef,
      mediaProject: { projectId: project.id },
    }
    useWorkspaceStore.setState({ activeWorkspaceRef: project.workspaceRef, committing: false })
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
    const receipt = { success: true, project, location: { directory: WORKSPACE + '/视频/工程' } }
    const get = vi.fn().mockResolvedValue(receipt)
    const save = vi.fn()
    const onChanged = vi.fn()
    Object.assign(window.cclinkStudio.mediaProjects, {
      get,
      save,
      onChanged: onChanged.mockReturnValue(() => {}),
    })
    await act(async () => root.render(<VideoCreationWorkspace tab={tab} />))
    expect(useBoundTab.getState()?.conversationId).toBeTruthy()
    const id = useBoundTab.getState()!.conversationId!
    return { receipt, project, get, save, id, changed: onChanged.mock.calls[0][0] }
  }

  it('blocks prefill synchronously on focus and change, preserving the draft until the last check', async () => {
    try {
      const { get, id, receipt, changed } = await mountBoundProject()
      useAgentStore.getState().setInput('保留草稿', id)
      let first!: () => void, last!: () => void
      get
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              first = () => resolve(receipt)
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              last = () => resolve(receipt)
            }),
        )
      const ask = () =>
        askVideoAgent({
          root: WORKSPACE,
          directory: receipt.location.directory,
          projectId: PROJECT_ID,
          versionId: CURRENT_VERSION_ID,
          versionLabel: 'v1',
          viewMode: 'video',
          intent: '改本段',
        })
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        await ask()
      })
      expect(useAgentStore.getState().input).toBe('保留草稿')
      expect(useBoundTab.getState()?.conversationId).toBe(id)
      expect(boundTabSendBlock(id)?.status).toBe('failed')
      await act(async () => {
        changed(WORKSPACE)
        first()
        await ask()
      })
      expect(boundTabSendBlock(id)?.status).toBe('failed')
      expect(useAgentStore.getState().conversations[id].mountedResources).toHaveLength(0)
      await act(async () => last())
      await vi.waitFor(() => expect(boundTabSendBlock(id)).toBeUndefined())
      await act(async () => {
        await ask()
      })
      expect(useAgentStore.getState().input).toContain('预填时版本')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renames only the saved project after the editor unmounts', async () => {
    try {
      const { save, id, project, receipt } = await mountBoundProject()
      let complete!: () => void
      save.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = () =>
              resolve({ ...receipt, project: { ...project, title: '已改名', revision: 4 } })
          }),
      )
      const input = container.querySelector('[aria-label="工程标题"]') as HTMLInputElement
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          '已改名',
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      act(() => {
        input.focus()
        input.blur()
      })
      expect(save).toHaveBeenCalledOnce()
      act(() => root.render(null))
      const ordinary = createProjectConversation(project.workspaceRef)
      await act(async () => complete())
      expect(useAgentStore.getState().activeConversationId).toBe(ordinary)
      expect(useAgentStore.getState().conversations[id].title).toBe('视频 · 已改名')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('blocks a missing version or deleted project and retries with the actual selected slice', async () => {
    stubTestIdentity()
    try {
      const project = createFixtureProject()
      const ref = project.workspaceRef
      const tab = {
        id: 'tab',
        title: project.title,
        type: 'media-production' as const,
        icon: '',
        workspaceRef: ref,
        mediaProject: { projectId: project.id, versionId: 'ver-douyin' },
      }
      useWorkspaceStore.setState({ activeWorkspaceRef: ref, committing: false })
      useAgentStore.setState(useAgentStore.getInitialState())
      useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
      const receipt = { success: true, project, location: { directory: WORKSPACE + '/视频/工程' } }
      const get = vi
        .fn()
        .mockResolvedValueOnce({ ...receipt, project: { ...project, versions: [] } })
        .mockResolvedValue(receipt)
      Object.assign(window.cclinkStudio.mediaProjects, { get })
      const waitForBinding = () =>
        vi.waitFor(async () => {
          await act(async () => {})
          expect(useBoundTab.getState()?.phase).toBe('ready')
        })
      await act(async () => root.render(<VideoCreationWorkspace tab={tab} />))
      expect(useBoundTab.getState()?.error).toContain('版本已不存在')
      await act(async () => useBoundTab.getState()?.retry())
      await waitForBinding()
      const bound = useBoundTab.getState()!
      expect(bound.video?.()).toMatchObject({
        versionId: 'ver-douyin',
        platform: 'douyin',
        aspectRatio: '9:16',
        scene: { id: SCENE_1, number: 1 },
        seconds: 0,
      })
      expect(useAgentStore.getState().conversations[bound.conversationId!].title).toBe(
        '视频 · ' + project.title,
      )
      get.mockResolvedValueOnce({ success: false, error: { message: '工程已移除' } })
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(useBoundTab.getState()?.error).toBe('工程已移除')
      expect(useBoundTab.getState()).toMatchObject({
        phase: 'failed',
        conversationId: bound.conversationId,
      })
      expect(container.querySelector('.video-studio')).toBeNull()
      await act(async () => useBoundTab.getState()?.retry())
      await waitForBinding()
      expect(useBoundTab.getState()?.conversationId).toBe(bound.conversationId)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('mounts 4-block sidebar, switches Video/Outline cleanly without dirtying, edits outline atomically, and exports active versionId', async () => {
    const project = createFixtureProject()
    const updateMock = vi.fn()
    const saveMock = vi.fn().mockResolvedValue(true)

    await act(async () => {
      root.render(
        <div>
          <PromotionalVideoSidebar
            workspacePath={WORKSPACE}
            workspaceRef={{ kind: 'local', path: WORKSPACE }}
          />
          <VideoEditor
            project={project}
            versionId={CURRENT_VERSION_ID}
            isActiveTab={true}
            directory={`${WORKSPACE}/视频/蓝牙戒指`}
            missing={[]}
            dirty={false}
            busy={false}
            error={null}
            save={saveMock}
            voiceover={vi.fn().mockResolvedValue(undefined)}
            mutate={vi.fn()}
            update={updateMock}
          />
        </div>,
      )
    })

    // 1. Left sidebar has 4 clean blocks, zero legacy Markdown/成片与交付 clutter
    expect(container.textContent).toContain('素材 (2)')
    expect(container.textContent).toContain('版本迭代 (2)')
    expect(container.textContent).toContain('发布平台与画幅')
    expect(container.textContent).toContain('编辑控制')
    expect(container.textContent).not.toContain('从 Markdown 稿件创建')
    expect(container.textContent).not.toContain('成片与交付')

    // 2. Multi-track timeline including A1/A2 waveforms rendered in Video mode
    expect(container.textContent).toContain('纲 · 章节')
    expect(container.textContent).toContain('V1 · 视频')
    expect(container.textContent).toContain('T1 · 字幕')
    expect(container.textContent).toContain('A1 · 原声/旁白')
    expect(container.textContent).toContain('A2 · 背景配乐')

    // 3. Clicking Outline tab switches cleanly WITHOUT dirtying project
    const outlineTab = Array.from(container.querySelectorAll('[role="tab"]')).find((el) =>
      el.textContent?.includes('大纲'),
    ) as HTMLButtonElement
    await act(async () => {
      outlineTab.click()
    })
    expect(container.textContent).toContain('大纲与叙事主线')
    expect(container.textContent).not.toContain('A1 · 原声/旁白')
    expect(updateMock).not.toHaveBeenCalled()

    // 4. Editing chapter text performs ONE atomic update (both outline.summary & scene.narration)
    const textarea = container.querySelector('.vo-chapter-field textarea') as HTMLTextAreaElement
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(textarea, '新口播文案测试')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(updateMock).toHaveBeenCalledTimes(1)
    const [atomicNext, atomicCommit] = updateMock.mock.calls[0]
    expect(atomicCommit).toBe(false)
    expect(atomicNext.video.outline.source).toBe('user-authored')
    expect(atomicNext.video.outline.chapters[0].summary).toBe('新口播文案测试')
    expect(atomicNext.scenes[0].narration).toBe('新口播文案测试')

    // 5. Clicking '+ 新建' in sidebar creates empty project directly (no start wizard)
    const newBtn = Array.from(container.querySelectorAll('.video-switcher button')).find((el) =>
      el.textContent?.includes('新建'),
    ) as HTMLButtonElement
    await act(async () => {
      newBtn.click()
    })
    expect(createProjectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: WORKSPACE,
        parent: '视频',
        start: { kind: 'empty' },
      }),
    )

    // 6. Export button opens preflight dialog and submits createTask cleanly
    const exportBtn = Array.from(container.querySelectorAll('.video-tab-header button')).find(
      (el) => el.textContent?.trim() === '导出',
    ) as HTMLButtonElement
    await act(async () => {
      exportBtn.click()
    })
    expect(container.querySelector('[aria-label="导出交付预检"]')).not.toBeNull()
    expect(container.textContent).toContain('落板 70 个元件')
    const confirmBtn = Array.from(container.querySelectorAll('.vpf-footer button')).find((el) =>
      el.textContent?.includes('确认导出发布包'),
    ) as HTMLButtonElement
    await act(async () => {
      confirmBtn.click()
    })
    expect(createTaskMock).toHaveBeenCalledTimes(1)
  })

  it('supports inline project rename, collapsible edit controls with canvas framing, and non-head version export isolation', async () => {
    const project = createFixtureProject()
    const updateMock = vi.fn()
    const saveMock = vi.fn().mockResolvedValue(true)

    await act(async () => {
      root.render(
        <div>
          <PromotionalVideoSidebar
            workspacePath={WORKSPACE}
            workspaceRef={{ kind: 'local', path: WORKSPACE }}
          />
          <VideoEditor
            project={project}
            versionId={CURRENT_VERSION_ID}
            isActiveTab={true}
            directory={`${WORKSPACE}/视频/蓝牙戒指`}
            missing={[]}
            dirty={false}
            busy={false}
            error={null}
            save={saveMock}
            voiceover={vi.fn().mockResolvedValue(undefined)}
            mutate={vi.fn()}
            update={updateMock}
          />
          {/* Second inactive tab must NOT double-mount into the single sidebar */}
          <VideoEditor
            project={project}
            versionId="ver-douyin"
            isActiveTab={false}
            directory={`${WORKSPACE}/视频/蓝牙戒指`}
            missing={[]}
            dirty={false}
            busy={false}
            error={null}
            save={saveMock}
            voiceover={vi.fn().mockResolvedValue(undefined)}
            mutate={vi.fn()}
            update={vi.fn()}
          />
        </div>,
      )
    })

    // Only one sidebar rail mounted despite two VideoEditor instances
    expect(container.querySelectorAll('.video-rail-v2')).toHaveLength(1)

    // Inline project rename
    const titleInput = container.querySelector('[aria-label="工程标题"]') as HTMLInputElement
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      inputSetter.call(titleInput, '蓝牙戒指精剪版')
      titleInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      titleInput.focus()
      titleInput.blur()
    })
    expect(updateMock).toHaveBeenCalledWith({ title: '蓝牙戒指精剪版' }, true)

    // Collapsible 编辑控制 starts collapsed; expanding reveals 画布取景遮挡
    expect(container.textContent).not.toContain('画布取景遮挡')
    const collapseBtn = container.querySelector('.video-collapse-toggle') as HTMLButtonElement
    await act(async () => {
      collapseBtn.click()
    })
    expect(container.textContent).toContain('画布取景遮挡')

    const framingBtn = Array.from(container.querySelectorAll('.video-control-grid button')).find(
      (el) => el.textContent?.includes('画布取景遮挡'),
    ) as HTMLButtonElement
    await act(async () => {
      framingBtn.click()
    })
    expect(container.querySelector('.video-framing-overlay')).not.toBeNull()

    const doneFramingBtn = Array.from(container.querySelectorAll('.vf-toolbar button')).find((el) =>
      el.textContent?.includes('完成取景'),
    ) as HTMLButtonElement
    await act(async () => {
      doneFramingBtn.click()
    })
    expect(container.querySelector('.video-framing-overlay')).toBeNull()
    expect(saveMock).toHaveBeenCalled()

    // Now render non-head version Tab ('ver-douyin') as active and verify isolated export
    createTaskMock.mockClear()
    await act(async () => {
      root.render(
        <div>
          <PromotionalVideoSidebar
            workspacePath={WORKSPACE}
            workspaceRef={{ kind: 'local', path: WORKSPACE }}
          />
          <VideoEditor
            project={project}
            versionId="ver-douyin"
            isActiveTab={true}
            directory={`${WORKSPACE}/视频/蓝牙戒指`}
            missing={[]}
            dirty={false}
            busy={false}
            error={null}
            save={saveMock}
            voiceover={vi.fn().mockResolvedValue(undefined)}
            mutate={vi.fn()}
            update={vi.fn()}
          />
        </div>,
      )
    })

    const douyinRadio = Array.from(container.querySelectorAll('[role="radio"]')).find((el) =>
      el.textContent?.includes('抖音 9:16'),
    ) as HTMLButtonElement
    expect(douyinRadio.getAttribute('aria-checked')).toBe('true')
    expect(container.textContent).toContain('10s (1 段)')

    // Toggle "手机安全区" on portrait tab even when options.frame is undefined
    const controlsToggle2 = container.querySelector('.video-collapse-toggle') as HTMLButtonElement
    if (controlsToggle2.getAttribute('aria-expanded') === 'false') {
      await act(async () => {
        controlsToggle2.click()
      })
    }
    const safeBtn = Array.from(container.querySelectorAll('.video-control-grid button')).find(
      (el) => el.textContent?.includes('手机安全区'),
    ) as HTMLButtonElement
    await act(async () => {
      safeBtn.click()
    })
    expect(container.querySelector('.video-safe')?.textContent).toContain('平台遮挡参考')

    const exportBtn = Array.from(container.querySelectorAll('.video-tab-header button')).find(
      (el) => el.textContent?.trim() === '导出',
    ) as HTMLButtonElement
    await act(async () => {
      exportBtn.click()
    })
    const confirmBtn = Array.from(container.querySelectorAll('.vpf-footer button')).find((el) =>
      el.textContent?.includes('确认导出发布包'),
    ) as HTMLButtonElement
    await act(async () => {
      confirmBtn.click()
    })
    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        aspectRatio: '9:16',
        versionId: 'ver-douyin',
      }),
    )
  })

  it('appends a second video asset to timeline via sidebar + button and keeps empty outline chapters isolated', async () => {
    const project = createFixtureProject()
    const [scene1, scene2] = project.scenes
    const secondAssetId = project.assets![1].id
    project.video!.outline = {
      source: 'user-authored',
      goal: '多素材演示',
      chapters: [
        { id: 'ch-1', title: '第 1 幕', summary: '包含两段', sceneIds: [scene1.id, scene2.id] },
        { id: 'ch-2', title: '第 2 幕（空章节）', summary: '', sceneIds: [] },
      ],
    }
    const updateMock = vi.fn()

    await act(async () => {
      root.render(
        <div>
          <PromotionalVideoSidebar
            workspacePath={WORKSPACE}
            workspaceRef={{ kind: 'local', path: WORKSPACE }}
          />
          <VideoEditor
            project={project}
            versionId={CURRENT_VERSION_ID}
            isActiveTab={true}
            directory={`${WORKSPACE}/视频/蓝牙戒指`}
            missing={[]}
            dirty={false}
            busy={false}
            error={null}
            save={vi.fn().mockResolvedValue(true)}
            voiceover={vi.fn().mockResolvedValue(undefined)}
            mutate={vi.fn()}
            update={updateMock}
          />
        </div>,
      )
    })

    // 1. Click "+" button on second video asset (camera.mp4) to append a new clip directly to V1 timeline
    const appendButtons = Array.from(
      container.querySelectorAll('button[title="追加为新片段到时间轴"]'),
    ) as HTMLButtonElement[]
    expect(appendButtons).toHaveLength(2)
    await act(async () => {
      appendButtons[1].click()
    })
    expect(updateMock).toHaveBeenCalledTimes(1)
    const [appendedProject, appendedCommit] = updateMock.mock.calls[0]
    expect(appendedCommit).toBe(true)
    expect(appendedProject.scenes).toHaveLength(3)
    expect(appendedProject.scenes[2].assetId).toBe(secondAssetId)
    expect(appendedProject.video.outline.chapters).toHaveLength(3)
    expect(appendedProject.video.outline.chapters[2].sceneIds).toEqual([
      appendedProject.scenes[2].id,
    ])

    // 2. Switch to Outline mode and edit the empty 2nd chapter: must NOT clobber scene-2 owned by chapter 1
    updateMock.mockClear()
    const outlineTab = Array.from(container.querySelectorAll('[role="tab"]')).find((el) =>
      el.textContent?.includes('大纲'),
    ) as HTMLButtonElement
    await act(async () => {
      outlineTab.click()
    })
    const textareas = Array.from(
      container.querySelectorAll('.vo-chapter-field textarea'),
    ) as HTMLTextAreaElement[]
    expect(textareas).toHaveLength(2)
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(textareas[1], '空章节说明')
      textareas[1].dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(updateMock).toHaveBeenCalledTimes(1)
    const [editedProject] = updateMock.mock.calls[0]
    expect(editedProject.video.outline.chapters[1].summary).toBe('空章节说明')
    expect(editedProject.scenes[1].narration).toBe(scene2.narration)

    // 3. Appending a short (<5s) primary recording via sidebar "+" clamps durationSeconds to sourceSeconds
    const shortProject = createFixtureProject()
    shortProject.video!.sourceSeconds = 2.4
    const shortUpdateMock = vi.fn()
    await act(async () => {
      root.render(
        <div>
          <PromotionalVideoSidebar
            workspacePath={WORKSPACE}
            workspaceRef={{ kind: 'local', path: WORKSPACE }}
          />
          <VideoEditor
            project={shortProject}
            versionId={CURRENT_VERSION_ID}
            isActiveTab={true}
            directory={`${WORKSPACE}/视频/蓝牙戒指`}
            missing={[]}
            dirty={false}
            busy={false}
            error={null}
            save={vi.fn().mockResolvedValue(true)}
            voiceover={vi.fn().mockResolvedValue(undefined)}
            mutate={vi.fn()}
            update={shortUpdateMock}
          />
        </div>,
      )
    })
    const shortAppendBtns = Array.from(
      container.querySelectorAll('button[title="追加为新片段到时间轴"]'),
    ) as HTMLButtonElement[]
    await act(async () => {
      shortAppendBtns[0].click()
    })
    expect(shortUpdateMock).toHaveBeenCalledTimes(1)
    expect(shortUpdateMock.mock.calls[0][0].scenes[2].durationSeconds).toBe(2.4)
  })
})
