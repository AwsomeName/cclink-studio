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
import { registerMediaProjectDraft } from './media-project-draft-registry'
import { CURRENT_VERSION_ID, deleteProjectVersion } from '@shared/media-production/video-versions'
import { PromotionalVideoSidebar } from './PromotionalVideoSidebar'
import { VideoEditor } from './VideoEditor'
import { useToastStore } from '../../components/common/Toast'
import { useCommandStore } from '../../stores/command-store'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { resolveContextMenu } from '../context-actions/resolve-context-menu'
import {
  createLocalEntryContextCommands,
  localEntryMenuContributions,
} from '../context-actions/domains/local-entry-context-actions'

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

  async function mountBoundProject(project = createFixtureProject(), withSidebar = false) {
    stubTestIdentity()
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
    await act(async () =>
      root.render(
        <>
          {withSidebar && (
            <PromotionalVideoSidebar
              workspacePath={WORKSPACE}
              workspaceRef={project.workspaceRef}
            />
          )}
          <VideoCreationWorkspace tab={tab} />
        </>,
      ),
    )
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

  describe('timeline audio and local files', () => {
    const directory = WORKSPACE + '/视频/蓝牙戒指'
    const external = '/external/bgm.wav'
    const commands = createLocalEntryContextCommands()
    const read = vi.fn()
    const stat = vi.fn()
    const reveal = vi.fn()
    const choose = vi.fn()
    const tasks = vi.fn()
    const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!
    const click = async (selector: string) =>
      act(async () => {
        button(selector).click()
      })
    const mediaEvent = async (element: HTMLMediaElement, type: string) => {
      await act(async () => {
        element.dispatchEvent(new Event(type))
      })
    }
    const readyVideo = async () => {
      const player = video()
      Object.defineProperty(player, 'readyState', { value: 4, configurable: true })
      player.play = vi.fn(async () => {
        Object.defineProperty(player, 'paused', { value: false, configurable: true })
      })
      player.pause = vi.fn(() => {
        Object.defineProperty(player, 'paused', { value: true, configurable: true })
      })
      await mediaEvent(player, 'loadedmetadata')
      return player
    }
    const signalPlaying = async () => {
      expect(video().play).toHaveBeenCalled()
      expect(video().paused).toBe(false)
      await mediaEvent(video(), 'playing')
    }
    const toggle = async () => {
      if (video() && !video().readyState) await readyVideo()
      await click('.vtl-play-btn')
      if (video() && button('.vtl-play-btn').ariaLabel === '暂停') await signalPlaying()
    }
    const music = () => container.querySelector<HTMLAudioElement>('audio[hidden]')!
    const voice = () => container.querySelector<HTMLAudioElement>('audio:not([hidden])')!
    const video = () => container.querySelector('video')!
    const activeTab = () =>
      useTabStore.getState().tabs.find((t) => t.id === useTabStore.getState().activeTabId)
    const metadata = async (audio: HTMLAudioElement, duration: number) => {
      Object.defineProperty(audio, 'duration', { value: duration, configurable: true })
      await act(async () => {
        audio.dispatchEvent(new Event('loadedmetadata'))
      })
    }
    const scrub = async (time: number) => {
      const input = container.querySelector('.vtl-scrubber')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          String(time),
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const menu = (selector: string) => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      container.querySelector(selector)!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      const target = useContextMenuStore.getState().target!
      const context = { source: 'context-menu' as const, target }
      const { items } = resolveContextMenu({
        context,
        commands,
        contributions: localEntryMenuContributions,
      })
      expect(items.map((item) => item.commandId)).toEqual(['localEntry.reveal'])
      return { context, item: items[0] }
    }

    let project: MediaProject
    beforeEach(() => {
      project = createFixtureProject()
      for (const id of ['bgm', 'speech', 'new']) {
        project.assets!.push({
          ...project.assets![0],
          kind: 'audio',
          id,
          fileName: id + '.wav',
          path: '/external/' + id + '.wav',
          mimeType: 'audio/wav',
        })
      }
      Object.assign(project.renderSettings!, {
        musicAssetId: 'bgm',
        narrationAssetId: 'speech',
        musicVolume: 0.32,
      })
      useWorkspaceStore.setState({ activeWorkspaceRef: project.workspaceRef, committing: false })
      useTabStore.setState({ tabs: [], activeTabId: null })
      useCommandStore.getState().registerCommands(commands)
      read.mockReset().mockImplementation(async (path: string) => ({
        kind: 'media',
        mimeType: 'audio/wav',
        content: btoa(path),
      }))
      stat.mockReset().mockImplementation(async (path: string) => ({
        type: path === directory ? 'directory' : 'file',
      }))
      choose.mockReset().mockResolvedValue({ canceled: true, filePaths: [] })
      reveal.mockReset().mockResolvedValue(undefined)
      tasks.mockReset().mockResolvedValue({ success: true, tasks: [] })
      Object.assign(window.cclinkStudio.fs, {
        renderFile: read,
        stat,
        revealLocalPath: reveal,
        resolveLocalFile: vi.fn(async (path: string) => ({
          path,
          workspacePath: path.startsWith(WORKSPACE) ? WORKSPACE : null,
          size: 1200,
        })),
      })
      Object.assign(window.cclinkStudio, { dialog: { showOpenDialog: choose } })
      window.cclinkStudio.mediaRender.listTasks = tasks
      HTMLVideoElement.prototype.requestVideoFrameCallback = vi.fn().mockReturnValue(1)
      HTMLVideoElement.prototype.cancelVideoFrameCallback = vi.fn()
    })
    afterEach(() => {
      useContextMenuStore.getState().hide('execute')
      useToastStore.getState().dismiss()
      for (const command of commands) useCommandStore.getState().unregisterCommand(command.id)
    })

    async function render(
      active = true,
      missing: string[] = [],
      version: string = CURRENT_VERSION_ID,
    ) {
      await act(async () => {
        root.render(
          <>
            <PromotionalVideoSidebar
              workspacePath={WORKSPACE}
              workspaceRef={project.workspaceRef}
            />
            <VideoEditor
              project={project}
              versionId={version}
              isActiveTab={active}
              directory={directory}
              missing={missing}
              dirty={false}
              busy={false}
              error={null}
              save={vi.fn()}
              voiceover={vi.fn()}
              mutate={vi.fn()}
              update={vi.fn()}
            />
          </>,
        )
      })
    }

    it('loops music at the mix volume, seeks both tracks and never restarts exhausted narration', async () => {
      await render()
      await metadata(music(), 3)
      await metadata(voice(), 5)
      music().play = vi.fn().mockResolvedValue(undefined)
      voice().play = vi.fn().mockResolvedValue(undefined)
      music().pause = vi.fn()
      expect(music().loop).toBe(true)
      expect(voice().loop).toBe(false)
      expect(music().volume).toBe(0.32)
      await toggle()
      expect(music().play).toHaveBeenCalledOnce()
      expect(voice().play).toHaveBeenCalledOnce()
      await click('[title="静音配乐轨"]')
      expect(music().muted).toBe(true)
      await click('[title="开启配乐轨"]')
      expect(music().muted).toBe(false)
      await toggle()
      expect(music().pause).toHaveBeenCalled()
      await scrub(13.5)
      expect(music().currentTime).toBe(1.5)
      expect(voice().currentTime).toBe(5)
      await toggle()
      expect(voice().play).toHaveBeenCalledOnce()
      await click('.vtl-clip-card')
      expect(music().currentTime).toBe(0)
      await scrub(4)
      expect(voice().currentTime).toBe(4)
      expect(music().currentTime).toBe(1)
    })

    it('keeps a single play request across cuts in the same source and stops short narration', async () => {
      project.scenes[1].assetId = ASSET_VIDEO_A
      project.scenes[1].clip!.start = 35
      Object.assign(project.renderSettings!, { musicVolume: undefined })
      await render()
      await metadata(music(), 4)
      await metadata(voice(), 5)
      expect(music().volume).toBe(0.18)
      music().play = vi.fn().mockResolvedValue(undefined)
      voice().play = vi.fn().mockResolvedValue(undefined)
      voice().pause = vi.fn()
      await toggle()
      for (const time of [7, 10, 36]) {
        await act(async () => {
          video().currentTime = time
          video().dispatchEvent(new Event('timeupdate'))
        })
      }
      expect(music().currentTime).toBe(3)
      expect(music().play).toHaveBeenCalledOnce()
      expect(voice().currentTime).toBe(5)
      expect(voice().pause).toHaveBeenCalled()
      expect(voice().play).toHaveBeenCalledOnce()
    })

    it('waits for actual video playback, pauses both tracks on buffering or failure and resyncs', async () => {
      await render()
      await metadata(music(), 3)
      await metadata(voice(), 9)
      const audio = [music(), voice()]
      for (const track of audio) {
        track.play = vi.fn().mockResolvedValue(undefined)
        track.pause = vi.fn()
      }
      await click('.vtl-play-btn')
      for (const track of audio) expect(track.play).not.toHaveBeenCalled()
      const player = await readyVideo()
      expect(player.play).toHaveBeenCalledOnce()
      for (const track of audio) expect(track.play).not.toHaveBeenCalled()
      await signalPlaying()
      for (const track of audio) expect(track.play).toHaveBeenCalledOnce()
      await mediaEvent(player, 'waiting')
      for (const track of audio) expect(track.pause).toHaveBeenCalled()
      player.currentTime = 4.5
      await signalPlaying()
      expect(music().currentTime).toBe(1.5)
      expect(voice().currentTime).toBe(4.5)
      for (const track of audio) {
        expect(track.play).toHaveBeenCalledTimes(2)
        vi.mocked(track.pause).mockClear()
      }
      await mediaEvent(player, 'error')
      for (const track of audio) expect(track.pause).toHaveBeenCalled()
      expect(button('.vtl-play-btn').ariaLabel).toBe('播放')
      await click('.vtl-play-btn')
      for (const track of audio) expect(track.play).toHaveBeenCalledTimes(2)
    })

    it('avoids per-frame writes across small drift, a natural loop and a contiguous cut', async () => {
      project.scenes[1].assetId = ASSET_VIDEO_A
      await render()
      const player = await readyVideo()
      const track = music()
      await metadata(track, 4)
      let position = 0
      const writeTime = vi.fn((value: number) => {
        position = value
      })
      Object.defineProperty(track, 'currentTime', { get: () => position, set: writeTime })
      track.play = vi.fn(async () => {
        Object.defineProperty(track, 'paused', { value: false, configurable: true })
      })
      track.pause = vi.fn()
      await toggle()
      for (const [time, audioTime] of [
        [1, 0.95],
        [4, 3.95],
        [10, 1.9],
      ]) {
        position = audioTime
        player.currentTime = time
        await mediaEvent(player, 'timeupdate')
      }
      expect(player.play).toHaveBeenCalledOnce()
      expect(track.play).toHaveBeenCalledOnce()
      expect(track.pause).not.toHaveBeenCalled()
      expect(writeTime).not.toHaveBeenCalled()
      player.currentTime = 11
      await mediaEvent(player, 'timeupdate')
      expect(writeTime).toHaveBeenCalledExactlyOnceWith(3)
      await scrub(12.5)
      expect(writeTime).toHaveBeenLastCalledWith(0.5)
    })

    it.each(['missing', 'delayed'])(
      'discards a %s scene seek when the outline previews a different scene',
      async (mode) => {
        if (mode === 'missing') project.scenes[1].assetId = null
        await render()
        await metadata(music(), 3)
        await scrub(11.5)
        await click('.video-mode-switch button:nth-child(2)')
        await click('.vo-preview-btn')
        const player = await readyVideo()
        expect(player.currentTime).toBe(0)
        expect(music().currentTime).toBe(0)
      },
    )

    it('keeps a delayed seek only while its source is unchanged', async () => {
      await render()
      await scrub(11.5)
      expect((await readyVideo()).currentTime).toBe(11.5)
      await scrub(1.5)
      project = {
        ...project,
        scenes: project.scenes.map((s) => ({ ...s, assetId: ASSET_VIDEO_B })),
      }
      await render()
      expect((await readyVideo()).currentTime).toBe(0)
    })

    it('follows the existing image timer and does not start without a visual URL', async () => {
      project.scenes = project.scenes.slice(0, 1)
      project.assets![0].kind = 'image'
      let ready!: () => void
      read.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            ready = () => resolve({ kind: 'image', content: 'YQ==', mimeType: 'image/png' })
          }),
      )
      await render()
      await metadata(music(), 4)
      music().play = vi.fn().mockResolvedValue(undefined)
      await toggle()
      expect(music().play).not.toHaveBeenCalled()
      vi.useFakeTimers()
      try {
        await act(async () => ready())
        expect(music().play).toHaveBeenCalledOnce()
        music().pause = vi.fn()
        await act(async () => {
          vi.advanceTimersByTime(10000)
        })
        expect(music().pause).toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('uses the current cursor on late load, follows scene transitions and stops at end', async () => {
      await render()
      await toggle()
      await act(async () => {
        video().currentTime = 7
        video().dispatchEvent(new Event('timeupdate'))
      })
      await metadata(music(), 4)
      expect(music().currentTime).toBe(3)
      const track = music()
      track.pause = vi.fn()
      track.play = vi.fn().mockResolvedValue(undefined)
      await act(async () => {
        video().dispatchEvent(new Event('ended'))
      })
      expect(track.currentTime).toBe(2)
      expect(track.play).not.toHaveBeenCalled()
      await readyVideo()
      expect(track.play).not.toHaveBeenCalled()
      await signalPlaying()
      expect(track.play).toHaveBeenCalledOnce()
      vi.mocked(track.pause).mockClear()
      await act(async () => {
        video().dispatchEvent(new Event('ended'))
      })
      expect(track.pause).toHaveBeenCalled()
      expect(button('.vtl-play-btn').ariaLabel).toBe('播放')
    })

    it('pauses the previous source on replacement, clearing, deactivation, version change and unmount', async () => {
      await render()
      await metadata(music(), 3)
      await toggle()
      const first = music()
      first.pause = vi.fn()
      project.renderSettings!.musicAssetId = 'new'
      await render()
      expect(first.pause).toHaveBeenCalled()
      const replacement = music()
      replacement.play = vi.fn().mockResolvedValue(undefined)
      await metadata(replacement, 4)
      expect(replacement.play).toHaveBeenCalled()
      replacement.pause = vi.fn()
      project.renderSettings!.musicAssetId = null
      await render()
      expect(replacement.pause).toHaveBeenCalled()
      expect(music()).toBeNull()
      project.renderSettings!.musicAssetId = 'bgm'
      await render()
      await metadata(music(), 3)
      await metadata(voice(), 5)
      for (const stop of [
        () => render(false),
        () => render(true, [], 'ver-douyin'),
        () =>
          act(async () => {
            root.render(null)
          }),
      ]) {
        const players = [music(), voice(), video()]
        for (const player of players) player.pause = vi.fn()
        await stop()
        for (const player of players) expect(player.pause).toHaveBeenCalled()
        if (!container.firstChild) break
        await render()
        expect(button('.vtl-play-btn').ariaLabel).toBe('播放')
        await toggle()
      }
    })

    it('reports unreadable, undecodable and synthesized tracks and disables absent file actions', async () => {
      read
        .mockRejectedValueOnce(new Error('不可读'))
        .mockRejectedValueOnce(new Error('没有配乐读取权限'))
      await render()
      expect(container.querySelector('.vtl-bgm')?.textContent).toContain('没有配乐读取权限')
      project.renderSettings!.musicAssetId = 'new'
      await render()
      await act(async () => {
        music().dispatchEvent(new Event('error'))
      })
      expect(container.querySelector('.vtl-bgm')?.textContent).toContain('解码失败')
      project.renderSettings!.musicAssetId = null
      project.video!.ambient = true
      await render()
      expect(container.textContent).toContain('合成配乐仅在导出时生成，预览无声')
      expect(button('[aria-label="在 Tab 中打开"]').disabled).toBe(true)
      expect(button('.vtl-bgm [title^="在 Finder"]').disabled).toBe(true)
      expect(menu('.vtl-bgm').item.enabled).toBe(false)
      project.video!.ambient = false
      await render()
      expect(container.textContent).toContain('未配置配乐')
      expect(menu('.vtl-bgm').item.enabled).toBe(false)
    })

    it('opens external references in a shared file Tab and keeps missing assets on reconnect', async () => {
      await render(true, [ASSET_VIDEO_A])
      await click('.video-resource-file')
      expect(choose).toHaveBeenCalledOnce()
      expect(button('.video-asset-row [title^="在 Finder"]').disabled).toBe(true)
      expect(menu('.video-asset-row').item.disabledReason).toContain('素材缺失')
      await click('.video-resource-file[title="' + external + '"]')
      expect(activeTab()).toMatchObject({
        type: 'file-preview',
        filePath: external,
        localExternal: true,
      })
      await click('[aria-label="在 Tab 中打开"]')
      expect(useTabStore.getState().tabs).toHaveLength(1)
      expect(window.cclinkStudio.fs.openPath).not.toHaveBeenCalled()
      await click('.video-asset-row:nth-child(2) .video-resource-file')
      expect(activeTab()?.filePath).toBe(project.assets![1].path)
    })

    const headOutput = {
      id: 'a',
      projectId: PROJECT_ID,
      workspacePath: WORKSPACE,
      status: 'succeeded',
      updatedAt: 1,
      versionId: CURRENT_VERSION_ID,
      versionLabel: 'v3 · B站横屏',
      outputPath: directory + '/成片/A.mp4',
    }
    const historyNotice = '有历史成片，但无法确认属于该版本，可在编辑控制的最近导出记录中查看'

    it.each([
      ['素材', '.video-resource-file', WORKSPACE + '/rec.mp4'],
      ['配乐', '[aria-label="在 Tab 中打开"]', external],
      ['版本成片', '[title="在 Tab 中播放成片"]', headOutput.outputPath],
      ['最近导出', '.video-task-item button', headOutput.outputPath],
    ])(
      'saves the active draft before opening %s and stays put on failure',
      async (_, selector, path) => {
        tasks.mockResolvedValue({ success: true, tasks: [headOutput] })
        try {
          const { save, receipt } = await mountBoundProject(project, true)
          save
            .mockResolvedValueOnce({ success: false, error: { message: '写入失败' } })
            .mockImplementation(async ({ project }) => ({
              ...receipt,
              project: { ...project, revision: 4 },
            }))
          await click('.video-mode-switch button:nth-child(2)')
          const input = container.querySelector('.vo-chapter-title')!
          await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
              input,
              '未保存的标题',
            )
            input.dispatchEvent(new Event('input', { bubbles: true }))
          })
          await click('.video-mode-switch button:first-child')
          await click('.video-collapse-toggle')
          expect(activeTab()?.dirty).toBe(true)
          expect(save).not.toHaveBeenCalled()
          await click(selector)
          expect(save).toHaveBeenCalledOnce()
          expect(activeTab()).toMatchObject({ id: 'bound', dirty: true })
          expect(useToastStore.getState().message).toContain('当前视频尚未保存')
          expect(window.cclinkStudio.fs.resolveLocalFile).not.toHaveBeenCalled()
          expect(stat).not.toHaveBeenCalled()
          await click(selector)
          expect(save).toHaveBeenCalledTimes(2)
          expect(save.mock.calls[1][0].project.video.outline.chapters[0].title).toBe('未保存的标题')
          expect(useTabStore.getState().tabs.find((t) => t.id === 'bound')?.dirty).toBe(false)
          expect(activeTab()?.filePath).toBe(path)
          expect(window.cclinkStudio.fs.openPath).not.toHaveBeenCalled()
        } finally {
          vi.unstubAllGlobals()
        }
      },
    )

    it('does not steal focus when the active tab changed during a draft save', async () => {
      const tab = {
        id: 'dirty',
        type: 'media-production' as const,
        dirty: true,
        title: '编辑中',
        icon: '',
        workspaceRef: project.workspaceRef,
        mediaProject: { projectId: PROJECT_ID },
      }
      useTabStore.setState({ activeTabId: tab.id, tabs: [tab] })
      const unregister = registerMediaProjectDraft(tab.id, {
        save: async () => {
          useTabStore.setState({ activeTabId: null })
          return true
        },
      })
      try {
        await render()
        await click('.video-resource-file')
        expect(useTabStore.getState().activeTabId).toBeNull()
        expect(window.cclinkStudio.fs.resolveLocalFile).not.toHaveBeenCalled()
      } finally {
        unregister()
      }
    })

    it('keeps automatic storyboard previews separate from exported files', async () => {
      tasks.mockResolvedValue({
        success: true,
        tasks: [
          {
            ...headOutput,
            review: {
              changes: [{ sceneId: 'a', index: 0, title: '开场', parts: ['字幕变化'] }],
              revision: 1,
              runId: 'turn',
              manual: true,
            },
          },
        ],
      })
      await render()
      expect(container.querySelector('.story-review')?.textContent).toContain('预览已完成')
      expect(container.querySelector('[title="在 Tab 中播放成片"]')).toBeNull()
      await click('.story-review [aria-expanded]')
      expect(container.querySelector('.story-review-list')?.textContent).toContain('之后有手动修改')
    })

    it.each(['promotion', 'AI cut', 'legacy shift', 'no label', 'no id'])(
      'does not attach historical output after %s',
      async (mode) => {
        const record: { versionId?: string; versionLabel?: string } = { ...headOutput }
        if (mode === 'legacy shift') {
          const entry = project.versions![0]
          project.versions = [
            { ...entry, id: undefined, label: 'A' },
            { ...entry, id: undefined, label: 'B' },
          ]
          record.versionId = 'legacy-v-0'
          record.versionLabel = 'A'
        }
        if (mode === 'no label') {
          record.versionId = 'ver-douyin'
          delete record.versionLabel
        }
        if (mode === 'no id') delete record.versionId
        tasks.mockResolvedValue({ success: true, tasks: [record] })
        await render()
        if (mode === 'promotion' || mode === 'legacy shift' || mode === 'AI cut') {
          expect(button('[title="在 Tab 中播放成片"]')).toBeTruthy()
          if (mode === 'AI cut')
            project = {
              ...project,
              video: { ...project.video!, activeVersionId: 'label:v3 · AI 剪辑' },
            }
          else
            project = deleteProjectVersion(
              project,
              mode === 'promotion' ? CURRENT_VERSION_ID : 'legacy-v-0',
            )!.project
          await render()
        }
        expect(button('[title="在 Tab 中播放成片"]')).toBeNull()
        expect(button('[title="该版本尚未导出成片"]')).toBeNull()
        expect(container.textContent).toContain(historyNotice)
        for (const row of container.querySelectorAll('.video-version-row')) {
          expect(row.querySelector('button[title="在 Finder 中打开工程目录"]')).toBeTruthy()
        }
        await click('.video-collapse-toggle')
        await click('.video-task-item button')
        expect(activeTab()?.filePath).toBe(headOutput.outputPath)
      },
    )

    it('keeps unassigned outputs accessible beyond the four recent exports', async () => {
      const newer = Array.from({ length: 5 }, (_, i) => ({
        ...headOutput,
        id: String(i),
        outputPath: directory + '/成片/' + i + '.mp4',
        updatedAt: 10 - i,
      }))
      tasks.mockResolvedValue({
        success: true,
        tasks: [...newer, { ...headOutput, versionLabel: undefined }],
      })
      await render()
      await click('.video-collapse-toggle')
      expect(container.querySelectorAll('.video-task-item')).toHaveLength(5)
      await click('.video-task-item:last-child button')
      expect(activeTab()?.filePath).toBe(headOutput.outputPath)
    })

    it('distinguishes reading, failure, retry and confirmed empty results, clearing stale links', async () => {
      let finish!: (value: unknown) => void
      tasks
        .mockResolvedValueOnce({ success: true, tasks: [headOutput] })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve
            }),
        )
        .mockRejectedValueOnce(new Error('连接断开'))
      await render()
      expect(button('[title="在 Tab 中播放成片"]')).toBeTruthy()
      await render(false)
      await render()
      expect(button('[title="正在读取成片任务…"]').disabled).toBe(true)
      expect(button('[title="在 Tab 中播放成片"]')).toBeNull()
      expect(menu('.video-version-row').item.enabled).toBe(false)
      await act(async () => {
        finish({ success: false, tasks: [], error: { message: '账本损坏' } })
      })
      expect(container.textContent).toContain('账本损坏')
      expect(button('[title="该版本尚未导出成片"]')).toBeNull()
      expect(menu('.video-version-row').item.enabled).toBe(false)
      await click('.video-rail-empty button')
      expect(container.textContent).toContain('连接断开')
      await click('.video-rail-empty button')
      expect(button('[title="该版本尚未导出成片"]').disabled).toBe(true)
      expect(menu('.video-version-row').item.enabled).toBe(true)
    })

    it('resolves only explicitly matched successful outputs and shares Finder commands across all rows', async () => {
      const output = directory + '/成片/latest.mp4'
      const success = {
        projectId: PROJECT_ID,
        workspacePath: WORKSPACE,
        status: 'succeeded',
        id: 'explicit',
        versionId: 'ver-douyin',
        versionLabel: '改名前的标签',
        updatedAt: 3,
        outputPath: output,
      }
      tasks.mockResolvedValue({
        success: true,
        tasks: [
          { ...success, id: 'failed', updatedAt: 5, status: 'failed', outputPath: 'failed.mp4' },
          { ...success, id: 'other', updatedAt: 4, versionId: 'current', projectId: 'other' },
          { ...success, id: 'old', updatedAt: 2, outputPath: 'old.mp4' },
          success,
        ],
      })
      await render()
      expect(button('[title="该版本尚未导出成片"]').disabled).toBe(true)
      await click('.video-version-row:nth-child(2) .video-version-open')
      expect(activeTab()).toMatchObject({
        type: 'media-production',
        mediaProject: { versionId: 'ver-douyin' },
      })
      await click('[title="在 Tab 中播放成片"]')
      expect(activeTab()?.filePath).toBe(output)
      for (const [row, path] of [
        ['.video-asset-row', project.assets![0].path],
        ['.vtl-bgm', external],
        ['.video-version-row:nth-child(2)', output],
        ['.video-version-row:first-child', directory],
      ]) {
        const action = path === directory ? vi.mocked(window.cclinkStudio.fs.openPath) : reveal
        action.mockClear()
        await click(row + ' [title^="在 Finder"]')
        expect(action).toHaveBeenCalledWith(path)
        const { context, item } = menu(row)
        expect(item.label).toBe(button(row + ' [title^="在 Finder"]').title)
        expect((await useCommandStore.getState().executeCommand(item.commandId, context)).ok).toBe(
          true,
        )
        expect(action).toHaveBeenCalledTimes(2)
        expect(action).toHaveBeenLastCalledWith(path)
      }
      useToastStore.getState().dismiss()
      stat.mockRejectedValue(new Error('ENOENT'))
      await click('[title="在 Tab 中播放成片"]')
      expect(useToastStore.getState().message).toContain('成片文件已删除')
      useToastStore.getState().dismiss()
      await click('[title="在 Finder 中显示成片"]')
      expect(useToastStore.getState().message).toContain('成片文件已删除')
    })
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
    expect(createTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: CURRENT_VERSION_ID }),
    )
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
