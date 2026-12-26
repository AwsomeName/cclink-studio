import type { Page } from 'playwright-core'
import type { ArticlePublishingState } from '../../../../shared/article-publishing/article-publishing-types'
import type {
  DispatchPermit,
  FrozenPublicationInput,
  PlatformBodyWriteInput,
  PlatformImageUploadInput,
  PlatformPublishingAdapter,
  PublicationHost,
  PublicationSession,
} from '../../publishing-platform-contract'
import { fillToutiaoDraft, uploadToutiaoDraftImage } from './toutiao-draft-input'
import { ToutiaoPublishingAdapter } from './toutiao-publishing-adapter'
import { observeToutiaoSubmission } from './toutiao-submission'

export class ToutiaoPlatformAdapter implements PlatformPublishingAdapter {
  readonly platformId = 'toutiao' as const
  private readonly inner = new ToutiaoPublishingAdapter()

  probe(page: Page, fields?: ArticlePublishingState['fields']) {
    return this.inner.probe(page, fields)
  }

  probeDraftList(page: Page) {
    return this.inner.probeDraftList(page)
  }

  verifyBody(page: Page, html: string) {
    return this.inner.verifyBody(page, html)
  }

  async writeBody(page: Page, input: PlatformBodyWriteInput, permit: DispatchPermit) {
    await fillToutiaoDraft(page, input.selector, input.text, permit)
    return { filled: input.selector, saveControlActivated: true }
  }

  async uploadImage(page: Page, input: PlatformImageUploadInput, permit: DispatchPermit) {
    await uploadToutiaoDraftImage(page, input.selector, [...input.paths], permit)
    return {
      files: input.paths.map((p) => p.split('/').pop()),
      saveControlActivated: true,
    }
  }

  async openPublicationSession(
    page: Page,
    frozen: FrozenPublicationInput,
    host: PublicationHost,
  ): Promise<PublicationSession> {
    const observer = observeToutiaoSubmission(
      page,
      {
        uid: frozen.uid,
        title: frozen.title,
        images: [...frozen.images],
      },
      () => host.isReceiptCurrent(),
    )
    let settled: Promise<{ kind: 'accepted'; platformStatus: string }> | undefined
    return {
      arm: () => observer.arm(),
      settle: () =>
        (settled ??= observer.finish().then((result) => ({
          kind: 'accepted' as const,
          platformStatus: result.status,
        }))),
      dispose: () => observer.dispose(),
    }
  }
}
