import { describe, expect, it } from 'vitest'
import { RendererLagAccumulator, longFrameScriptKey } from './renderer-lag-sampler'
import { parseRendererLagWindowInput } from '@shared/runtime-lag'

describe('RendererLagAccumulator', () => {
  it('汇总长帧阻塞、脚本与渲染耗时，并按脚本归因排序', () => {
    const acc = new RendererLagAccumulator('loaf')
    acc.add({
      startTime: 100,
      duration: 300,
      blockingDuration: 250,
      renderStart: 350,
      scripts: [
        {
          duration: 200,
          invokerType: 'user-callback',
          invoker: 'IpcRenderer.onmessage',
          sourceURL: 'file:///app/index-abc.js?x=1',
          sourceFunctionName: 'dispatch',
          sourceCharPosition: 4567,
        },
        {
          duration: 40,
          invokerType: 'event-listener',
          invoker: 'DIV.onclick',
          sourceURL: 'file:///app/index-abc.js',
          sourceCharPosition: 10,
        },
      ],
    })
    acc.add({
      startTime: 1000,
      duration: 120,
      blockingDuration: 70,
      scripts: [
        {
          duration: 100,
          invokerType: 'user-callback',
          invoker: 'IpcRenderer.onmessage',
          sourceURL: 'file:///app/index-abc.js',
          sourceFunctionName: 'dispatch',
          sourceCharPosition: 4567,
        },
      ],
    })
    const out = acc.flush(5000, 88)
    expect(out).toMatchObject({
      windowStart: 5000,
      source: 'loaf',
      longFrameCount: 2,
      longFrameTotalMs: 420,
      longFrameMaxMs: 300,
      blockingMs: 320,
      scriptMs: 340,
      renderMs: 50,
      jsHeapMb: 88,
    })
    expect(out.topScripts[0]).toEqual({
      key: 'user-callback:IpcRenderer.onmessage dispatch @index-abc.js:4567',
      count: 2,
      durationMs: 300,
      maxMs: 200,
    })
    // 上报内容必须能通过主进程的边界校验。
    expect(parseRendererLagWindowInput(out)).toEqual(out)
    expect(acc.flush(15000, null)).toMatchObject({ longFrameCount: 0, topScripts: [] })
  })

  it('longtask 降级时用超出 50ms 的部分估算阻塞', () => {
    const acc = new RendererLagAccumulator('longtask')
    acc.add({ startTime: 0, duration: 180 })
    expect(acc.flush(0, null)).toMatchObject({ blockingMs: 130, scriptMs: 0 })
  })

  it('脚本 key 不带查询参数且有长度上限', () => {
    expect(longFrameScriptKey({ duration: 1, sourceURL: 'https://x/a.js?token=secret' })).toBe(
      'unknown @a.js:-1',
    )
    expect(longFrameScriptKey({ duration: 1, invoker: 'x'.repeat(500) }).length).toBe(200)
  })

  it('主进程拒绝越界的上报', () => {
    expect(() =>
      parseRendererLagWindowInput({ source: 'loaf', topScripts: [], windowStart: -1 }),
    ).toThrow()
    expect(() => parseRendererLagWindowInput({ source: 'bad', topScripts: [] })).toThrow()
  })
})
