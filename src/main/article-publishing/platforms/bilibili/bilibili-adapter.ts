import type { Page } from 'playwright-core'
import type { ArticlePublishingState } from '../../../../shared/article-publishing/article-publishing-types'
import type {
  ComposerPreflightSnapshot,
  DispatchPermit,
  FrozenPublicationInput,
  ImageUploadSession,
  PlatformBodyWriteInput,
  PlatformImageSource,
  PlatformImageUploadInput,
  PlatformPublishingAdapter,
  PublicationHost,
  PublicationReceipt,
  PublicationSession,
} from '../../publishing-platform-contract'
import { pasteBilibiliBody } from './bilibili-body-input'
import { uploadBilibiliImage } from './bilibili-image-upload'
import { finishBilibiliSubmission, observeBilibiliSubmission } from './bilibili-publication'
import {
  BILIBILI_BODY,
  BilibiliPublishingAdapter,
  readBilibiliComposer,
} from './bilibili-publishing-adapter'
import { observeBilibiliImageUpload } from './bilibili-upload-receipt'

export class BilibiliPlatformAdapter implements PlatformPublishingAdapter<PublicationReceipt> {
  readonly platformId = 'bilibili' as const
  readonly selectors = { bodyReady: BILIBILI_BODY } as const
  private readonly inner = new BilibiliPublishingAdapter()

  probe(
    page: Page,
    _fields?: ArticlePublishingState['fields'],
    _draftId?: string,
    assets: readonly PlatformImageSource[] = [],
  ) {
    return this.inner.probe(page, assets)
  }

  probeDraftList(page: Page) {
    return this.inner.probeDraftList(page)
  }

  verifyBody(page: Page, html: string, assets: readonly PlatformImageSource[] = []) {
    return this.inner.verifyBody(page, html, assets)
  }

  async readComposerSnapshot(
    page: Page,
    assets: readonly PlatformImageSource[] = [],
  ): Promise<ComposerPreflightSnapshot> {
    const live = await readBilibiliComposer(page, assets)
    return {
      recognized: live.recognized,
      url: live.url,
      uid: live.uid,
      title: live.title,
      text: live.text,
      publishSelector: live.publishSelector,
      visibilityPublic: live.visibility === 'public',
      bodyStructureValid: live.bodyStructureValid,
      immediatePublishPresent: live.immediatePublishPresent,
      imageEnumerationComplete: live.imageEnumerationComplete,
      images: live.images,
    }
  }

  async writeBody(page: Page, input: PlatformBodyWriteInput, permit: DispatchPermit) {
    if (
      new URL(page.url()).pathname !== '/' ||
      input.selector !== 'div[placeholder="有什么想和大家分享的？"]'
    ) {
      throw new Error('B站正文目标或派发许可不匹配')
    }
    const body = page.locator(input.selector)
    await pasteBilibiliBody(body, input.text, permit)
    return { filled: input.selector }
  }

  async uploadImage(page: Page, input: PlatformImageUploadInput, permit: DispatchPermit) {
    await uploadBilibiliImage(page, input.selector, [...input.paths], permit)
    return {
      dispatched: 'file-selection',
      files: input.paths.map((p) => p.split('/').pop()),
      uploadVerified: false,
      next: '核验本次唯一新增图片、上传结果及加载；结果未知禁止重复上传',
    }
  }

  openImageUploadSession(page: Page): ImageUploadSession {
    const observer = observeBilibiliImageUpload(page)
    return {
      arm: () => observer.arm(),
      receiptAfterSuccess: async () => ({ platformUrl: await observer.finish() }),
      assertUnique: () => observer.assertUnique(),
      dispose: () => observer.dispose(),
    }
  }

  async openPublicationSession(
    page: Page,
    frozen: FrozenPublicationInput,
    host: PublicationHost,
  ): Promise<PublicationSession<PublicationReceipt>> {
    const observer = await observeBilibiliSubmission(
      page,
      {
        uid: frozen.uid,
        text: frozen.text,
        images: [...frozen.images],
      },
      async (facts) => {
        await host.recordProgress({ type: 'submission-facts', facts })
      },
    )
    let continuePromise: Promise<{ kind: 'receipt'; receipt: PublicationReceipt }> | undefined
    return {
      arm: () => observer.arm(),
      settle: (mode) => {
        if (mode === 'receipt-only') {
          return observer.finish().then((receipt) => ({ kind: 'receipt' as const, receipt }))
        }
        return (continuePromise ??= finishBilibiliSubmission(page, observer, {
          isCurrent: () => host.isCurrent(),
          revalidate: async () => {
            await frozen.revalidate?.()
          },
          record: async (result) => {
            await host.recordProgress({ type: 'step', result })
          },
          authorizeFollowup: host.authorizeFollowupDispatch,
        }).then((receipt) => ({ kind: 'receipt' as const, receipt })))
      },
      dispose: async () => {
        await observer.dispose()
      },
    }
  }
}
