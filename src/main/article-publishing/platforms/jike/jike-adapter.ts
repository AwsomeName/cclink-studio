import type { Page } from 'playwright-core'
import { jikeImageIdentity } from '../../../../shared/article-publishing/jike-identity'
import type {
  DispatchPermit,
  FrozenPublicationInput,
  PlatformBodyWriteInput,
  PlatformPublishingAdapter,
  PublicationReceipt,
  PublicationSession,
} from '../../publishing-platform-contract'
import { fillJikeBody } from './jike-body-input'
import { observeJikeSubmission } from './jike-publication'
import { JikePublishingAdapter } from './jike-publishing-adapter'

export class JikePlatformAdapter implements PlatformPublishingAdapter<PublicationReceipt> {
  readonly platformId = 'jike' as const
  private readonly inner = new JikePublishingAdapter()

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
    return fillJikeBody(page, input.selector, input.text, permit)
  }

  async openPublicationSession(
    page: Page,
    frozen: FrozenPublicationInput,
  ): Promise<PublicationSession<PublicationReceipt>> {
    const imageKeys = frozen.images.map((src) => jikeImageIdentity(src))
    if (imageKeys.some((key) => !key)) {
      throw new Error('即刻提交前逐图身份未完整核验')
    }
    const observer = observeJikeSubmission(page, {
      accountId: frozen.uid,
      text: frozen.text,
      imageKeys: imageKeys as string[],
    })
    let completion: Promise<{ kind: 'receipt'; receipt: PublicationReceipt }> | undefined
    return {
      arm: () => observer.arm(),
      settle: () =>
        (completion ??= observer.finish().then((receipt) => ({
          kind: 'receipt' as const,
          receipt: {
            uid: receipt.accountId,
            id: receipt.id,
            url: receipt.url,
          },
        }))),
      dispose: () => observer.dispose(),
    }
  }
}
