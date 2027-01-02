import type { Page } from 'playwright-core'
import { weiboImageIdentity } from '../../../../shared/article-publishing/weibo-identity'
import type {
  ComposerPreflightSnapshot,
  DispatchPermit,
  FindPublicationCandidateInput,
  FrozenPublicationInput,
  PlatformBodyWriteInput,
  PlatformPublishingAdapter,
  PublicationCandidate,
  PublicationReceipt,
  PublicationSession,
  SettleResult,
} from '../../publishing-platform-contract'
import { fillWeiboBody } from './weibo-body-input'
import {
  findWeiboPublicationCandidate,
  observeWeiboSubmission,
  WeiboReceiptTimeoutError,
} from './weibo-publication'
import { readWeiboComposer, WeiboPublishingAdapter } from './weibo-publishing-adapter'

export class WeiboPlatformAdapter implements PlatformPublishingAdapter<PublicationReceipt> {
  readonly selectors = { bodyReady: 'article.woo-panel-main div[class*="wbtext"]' }
  readonly platformId = 'weibo' as const
  private readonly inner = new WeiboPublishingAdapter()

  probe(page: Page) {
    return this.inner.probe(page)
  }

  probeDraftList(page: Page) {
    return this.inner.probeDraftList(page)
  }

  verifyBody(page: Page, html: string) {
    return this.inner.verifyBody(page, html)
  }

  async readComposerSnapshot(page: Page): Promise<ComposerPreflightSnapshot> {
    const live = await readWeiboComposer(page)
    return {
      recognized: live.recognized,
      url: live.url,
      uid: live.uid,
      title: '',
      text: live.text,
      visibilityPublic: Boolean(live.privacy),
      imageEnumerationComplete: live.imageEnumerationComplete,
      images: live.images,
    }
  }

  findPublicationCandidate(
    page: Page,
    input: FindPublicationCandidateInput,
  ): Promise<PublicationCandidate | null> {
    return findWeiboPublicationCandidate(page, {
      uid: input.uid,
      imageIds: [...input.imageIds],
    })
  }

  writeBody(page: Page, input: PlatformBodyWriteInput, permit: DispatchPermit) {
    return fillWeiboBody(page, input.selector, input.text, permit)
  }

  async openPublicationSession(
    page: Page,
    frozen: FrozenPublicationInput,
  ): Promise<PublicationSession<PublicationReceipt>> {
    const imageIds = frozen.images.map((src) => weiboImageIdentity(src))
    if (imageIds.some((id) => !id)) {
      throw new Error('微博提交前逐图身份未完整核验')
    }
    const observer = observeWeiboSubmission(page, {
      uid: frozen.uid,
      text: frozen.text,
      imageIds: imageIds as string[],
    })
    let completion: Promise<SettleResult<PublicationReceipt>> | undefined
    return {
      arm: () => observer.arm(),
      settle: () =>
        (completion ??= observer.finish().then(
          (receipt) => ({
            kind: 'receipt' as const,
            receipt: {
              uid: receipt.uid,
              id: receipt.id,
              url: `https://weibo.com/${receipt.uid}/${receipt.id}`,
            },
          }),
          (error) => {
            if (error instanceof WeiboReceiptTimeoutError) {
              return {
                kind: 'unknown' as const,
                code: 'receipt-timeout' as const,
                message: error.message,
              }
            }
            throw error
          },
        )),
      dispose: () => observer.dispose(),
    }
  }
}
