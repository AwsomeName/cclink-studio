import { EventEmitter } from 'node:events'
import type { Page, Request, Response } from 'playwright-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  observeWeiboSubmission,
  findWeiboPublicationCandidate,
  parseWeiboPublicationUrl,
  weiboImageIdentity,
} from './platforms/weibo/weibo-publication'

const target = { uid: '5961101548', text: 'Frozen article\n正文', imageIds: ['imageA', 'imageB'] }
function fixture() {
  const events = new EventEmitter()
  const observer = observeWeiboSubmission(events as unknown as Page, target)
  const request = (data: unknown = { status: target.text, pic_ids: target.imageIds }) =>
    ({
      method: () => 'POST',
      url: () => 'https://weibo.com/ajax/statuses/update',
      postData: () => JSON.stringify(data),
    }) as Request
  const response = (req: Request, overrides: object = {}) =>
    ({
      request: () => req,
      json: async () => ({
        ok: 1,
        data: {
          user: { idstr: target.uid },
          mblogid: 'RhAKon2wi',
          pic_ids: target.imageIds,
          ...overrides,
        },
      }),
    }) as Response
  return { events, observer, request, response }
}
afterEach(() => vi.useRealTimers())
describe('Weibo read-only feed candidate recovery', () => {
  it.each([
    'exact',
    'wrong-account',
    'wrong-image',
    'reordered',
    'unloaded',
    'duplicate',
    'ambiguous-link',
    'wrong-page',
    'empty-gallery',
  ] as const)(
    'only offers a unique matching gallery for subsequent public-page verification: %s',
    async (mode) => {
      const link = `https://weibo.com/${mode === 'wrong-account' ? '1234567890' : target.uid}/RhAKon2wi`
      const images = (
        mode === 'wrong-image'
          ? ['other', 'imageB']
          : mode === 'reordered'
            ? ['imageB', 'imageA']
            : target.imageIds
      ).map((id) => ({
        src: `https://wx1.sinaimg.cn/bmiddle/${id}.jpg`,
        loaded: mode !== 'unloaded',
      }))
      const card = {
        links:
          mode === 'ambiguous-link'
            ? [link, `https://weibo.com/${target.uid}/RhAKon2wj`]
            : [link, link],
        images,
      }
      const evaluate = vi.fn(async () => (mode === 'duplicate' ? [card, card] : [card]))
      const page = {
        url: () => (mode === 'wrong-page' ? 'https://weibo.com.evil/' : 'https://weibo.com/'),
        evaluate,
      }
      const result = await findWeiboPublicationCandidate(page as never, {
        uid: target.uid,
        imageIds: mode === 'empty-gallery' ? [] : target.imageIds,
      })
      expect(result?.url ?? null).toBe(mode === 'exact' ? link : null)
      if (mode === 'wrong-page' || mode === 'empty-gallery') expect(evaluate).not.toHaveBeenCalled()
    },
  )
})
describe('Weibo bound submission receipt', () => {
  it('accepts only an armed matching request, preserving the platform post ID', async () => {
    const f = fixture()
    f.observer.arm()
    const req = f.request()
    f.events.emit('request', req)
    f.events.emit('response', f.response(req))
    await expect(f.observer.finish()).resolves.toEqual({
      uid: target.uid,
      id: 'RhAKon2wi',
      url: 'https://weibo.com/5961101548/RhAKon2wi',
    })
    f.observer.dispose()
    expect(f.events.listenerCount('request')).toBe(0)
    expect(f.events.listenerCount('response')).toBe(0)
  })
  it.each(['unarmed', 'wrong-text', 'wrong-images', 'unrelated-response'] as const)(
    'never attributes %s traffic',
    async (scenario) => {
      vi.useFakeTimers()
      const f = fixture()
      if (scenario !== 'unarmed') f.observer.arm()
      const req = f.request({
        status: scenario === 'wrong-text' ? 'other' : target.text,
        pic_ids: scenario === 'wrong-images' ? ['other'] : target.imageIds,
      })
      f.events.emit('request', req)
      f.events.emit('response', f.response(scenario === 'unrelated-response' ? f.request() : req))
      const check = expect(f.observer.finish()).rejects.toThrow('禁止再次发送')
      await vi.advanceTimersByTimeAsync(30_000)
      await check
      f.observer.dispose()
    },
  )
  it.each([
    { user: { idstr: '1234567890' } },
    { pic_ids: ['imageB', 'imageA'] },
    { mblogid: '../../other' },
  ])('rejects a receipt with mismatched identity %j', async (fields) => {
    const f = fixture()
    f.observer.arm()
    const req = f.request()
    f.events.emit('request', req)
    f.events.emit('response', f.response(req, fields))
    await expect(f.observer.finish()).rejects.toThrow('只核验，不重发')
    f.observer.dispose()
  })
  it('reports only bounded redacted shapes on timeout without matching alternate fields', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.observer.arm()
    const value = 'privateValue'
    const data = {
      text: target.text,
      photos: target.imageIds,
      count: 2,
      visible: true,
      info: { value },
      accessToken: value,
      my_sign: value,
      secret: value,
      cookie: value,
      auth: value,
      apiKey: value,
      st: value,
      ST: value,
      custom: value,
      list: [value],
      [target.text]: value,
      'field with prose': value,
      '12345': value,
      imageA: value,
      abcdefabcdefabcdef: value,
      id99999999: value,
    }
    for (let i = 0; i < 10; i++)
      f.events.emit(
        'request',
        f.request(
          i % 2
            ? { status: 'different', pic_ids: target.imageIds, St: value }
            : { pic_ids: target.imageIds, status: 'different', st: value },
        ),
      )
    f.events.emit('request', {
      ...f.request(data),
      url: () => 'https://weibo.com/ajax/12345678/abcdefghijklmnopqrs/add?query=hidden',
    })
    f.events.emit('request', {
      ...f.request(),
      postData: () => 'content=privateValue&auth=secret&pic_ids=imageA',
    })
    for (let i = 0; i < 20; i++)
      f.events.emit(
        'request',
        f.request(
          Object.fromEntries(Array.from({ length: 30 }, (_, n) => ['fieldName' + n, value])),
        ),
      )
    const result = f.observer.finish().catch((e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(30000)
    const message = (await result) as string
    expect(message).toContain(
      '/ajax/*/*/add count=number,custom=string,info=object,list=array[1],photos=array[2],text=string,visible=boolean',
    )
    expect(message.match(/pic_ids=array\[2\],status=string/gu)).toHaveLength(1)
    expect(message).toContain('content=string')
    expect(message).not.toMatch(/\bst\b|different/iu)
    expect(message).not.toMatch(
      /Frozen|正文|imageA|privateValue|12345678|abcdefghijkl|query|hidden|token|sign|secret|cookie|auth|key|prose|99999|fieldName12/iu,
    )
    expect(message.length).toBeLessThan(1400)
    expect(message.split(' | ')).toHaveLength(4)
    f.observer.dispose()
  })
  it('does not accept two matching dispatches as one result', async () => {
    const f = fixture()
    f.observer.arm()
    f.events.emit('request', f.request())
    f.events.emit('request', f.request())
    await expect(f.observer.finish()).rejects.toThrow('多个同稿提交')
    f.observer.dispose()
  })
  it('rejects lookalike origins and keeps platform image identity across sizes', () => {
    expect(parseWeiboPublicationUrl('https://weibo.com.evil/5961101548/RhAKon2wi')).toBeNull()
    expect(parseWeiboPublicationUrl('https://x@weibo.com/5961101548/RhAKon2wi')).toBeNull()
    expect(weiboImageIdentity('https://wx1.sinaimg.cn/bmiddle/imageA.jpg')).toBe('imageA')
    expect(weiboImageIdentity('https://wx2.sinaimg.cn/large/imageA.jpg')).toBe('imageA')
    expect(weiboImageIdentity('https://wx1.sinaimg.cn.evil/large/imageA.jpg')).toBeNull()
  })
})
