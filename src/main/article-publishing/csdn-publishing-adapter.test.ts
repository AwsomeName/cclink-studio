// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://mp.csdn.net/mp_blog/creation/editor/12345"}
import { describe, expect, it, vi } from 'vitest'
import {
  CSDN_ACCOUNT_EVIDENCE_REGION_SELECTOR,
  CSDN_SAVE_STATUS_SELECTOR,
  CsdnPublishingAdapter,
  classifyCsdnSaveStatus,
  resolveCsdnPlatformAccountId,
} from './platforms/csdn/csdn-publishing-adapter'

describe('CsdnPublishingAdapter recovery evidence', () => {
  it.each([
    '今日发文额度已用完，可去这里提升额度',
    '今日发文已达上限',
    '你今天已经发了 17 篇，已达日发文上限',
    '发文上限卡住了？',
  ])('only blocks publishing on visible quota chrome %s', async (message) => {
    document.body.innerHTML =
      '<textarea placeholder="标题">' +
      message +
      '</textarea><div role="textbox" contenteditable="true"><div class="status">' +
      message +
      '</div></div><textarea placeholder="摘要">' +
      message +
      '</textarea><button name="submit">发布文章</button><button name="save">保存草稿</button><footer style="display:none">' +
      message +
      '</footer>'
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 10, 10))
    try {
      const page = { evaluate: (read: (args: unknown) => unknown, args: unknown) => read(args) }
      const probe = () => new CsdnPublishingAdapter().probe(page as never)
      expect((await probe()).selectors.publish).toBeTruthy()
      const hint = document.querySelector('footer')!
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.innerHTML =
        '<textarea placeholder="摘要">' +
        message +
        '</textarea><span style="display:none">' +
        message +
        '</span>'
      document.body.append(dialog)
      expect((await probe()).selectors.publish).toBeTruthy()
      if (!message.includes('额度')) hint.setAttribute('role', 'dialog')
      hint.style.display = 'block'
      const limited = await probe()
      expect(limited.submissionUnavailableReason).toContain('额度已用完')
      expect(limited.selectors.publish).toBeUndefined()
      expect(limited.selectors.save).toBeTruthy()
      hint.remove()
      expect((await probe()).selectors.publish).toBeTruthy()
    } finally {
      rect.mockRestore()
      document.body.replaceChildren()
    }
  })

  it.each([true, false])(
    'uses server comparison, not a stale saved toast, for CKEditor (%s)',
    async (matches) => {
      const page = {
        evaluate: vi.fn(async () => ({
          url: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
          pageKind: 'editor',
          accountHrefCandidates: ['https://blog.csdn.net/test-user'],
          bodySelector: 'body.cke_editable[contenteditable="true"]',
          bodyFrameSelector: 'iframe.cke_wysiwyg_frame',
          bodyTextLength: 120,
          imageEnumerationComplete: true,
          images: [],
          titleValue: 'Article',
          selectors: {},
          saveStatusTexts: ['草稿已保存'],
          savedDraftMatches: matches,
          savedDraftDiagnostic: 'CSDN 原稿回读：正文=true；摘要=false',
          publishedLinks: [],
        })),
      }
      const probe = await new CsdnPublishingAdapter().probe(page as never)
      expect(probe.saveState).toBe(matches ? 'saved' : 'unknown')
      if (!matches) expect(probe.saveEvidence).toBe('CSDN 原稿回读：正文=true；摘要=false')
      expect(probe).toMatchObject({
        platformAccountId: 'csdn:test-user',
        draftId: '164148817',
        editor: { bodyFrameSelector: 'iframe.cke_wysiwyg_frame' },
      })
    },
  )

  it('does not treat article-body profile links or saved-looking prose as account/save evidence', () => {
    expect(CSDN_ACCOUNT_EVIDENCE_REGION_SELECTOR).not.toMatch(/body|article|main/iu)
    expect(CSDN_SAVE_STATUS_SELECTOR).not.toMatch(/body|article|main/iu)
    expect(
      resolveCsdnPlatformAccountId('https://mp.csdn.net/mp_blog/creation/editor/164148817', []),
    ).toBeUndefined()
    expect(classifyCsdnSaveStatus([])).toEqual({ state: 'unknown' })
    expect(classifyCsdnSaveStatus(['保存草稿', '保存并预览'])).toEqual({ state: 'unknown' })
  })

  it('prefers an active saving signal over a stale saved signal in bounded status controls', () => {
    expect(classifyCsdnSaveStatus(['草稿已保存 18:20', '正在保存...'])).toEqual({
      state: 'saving',
      evidence: '正在保存',
    })
  })

  it('rejects ambiguous account evidence from the bounded account chrome', () => {
    expect(
      resolveCsdnPlatformAccountId('https://mp.csdn.net/mp_blog/manage/article', [
        'https://blog.csdn.net/right-user',
        'https://blog.csdn.net/wrong-user',
      ]),
    ).toBeUndefined()
  })

  it('extracts exact draft identities from a supported management page', async () => {
    const adapter = new CsdnPublishingAdapter()
    const page = {
      evaluate: vi.fn(async () => ({
        url: 'https://mp.csdn.net/mp_blog/manage/article',
        draftSectionUrl: 'https://mp.csdn.net/mp_blog/manage/article?type=draft',
        accountHrefCandidates: ['https://blog.csdn.net/test-user'],
        links: [
          {
            url: 'https://editor.csdn.net/md/?articleId=164148817&from=drafts',
            title: 'Article',
          },
        ],
      })),
    }

    const result = await adapter.probeDraftList(page as never)

    expect(result).toMatchObject({
      pageSupported: true,
      draftSectionUrl: 'https://mp.csdn.net/mp_blog/manage/article?type=draft',
      candidates: [
        {
          draftId: '164148817',
          url: 'https://editor.csdn.net/md/?articleId=164148817&from=drafts',
          title: 'Article',
        },
      ],
    })
    expect(result.platformAccountId).toBe('csdn:test-user')
  })

  it('does not follow a draft-section link outside the supported CSDN management surface', async () => {
    const adapter = new CsdnPublishingAdapter()
    const page = {
      evaluate: vi.fn(async () => ({
        url: 'https://mp.csdn.net/mp_blog/manage/article',
        draftSectionUrl: 'javascript:alert(1)',
        accountHrefCandidates: [],
        links: [],
      })),
    }

    await expect(adapter.probeDraftList(page as never)).resolves.not.toHaveProperty(
      'draftSectionUrl',
    )
  })
})
