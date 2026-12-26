import type { Page } from 'playwright-core'
import { weiboImageIdentity } from '../../../../shared/article-publishing/weibo-identity'
import type {
  DispatchPermit,
  FrozenPublicationInput,
  PlatformBodyWriteInput,
  PlatformPublishingAdapter,
  PublicationReceipt,
  PublicationSession,
  SettleResult,
} from '../../publishing-platform-contract'
import { fillWeiboBody } from './weibo-body-input'
import { observeWeiboSubmission, WeiboReceiptTimeoutError } from './weibo-publication'
import { WeiboPublishingAdapter } from './weibo-publishing-adapter'

export class WeiboPlatformAdapter implements PlatformPublishingAdapter<PublicationReceipt> {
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
