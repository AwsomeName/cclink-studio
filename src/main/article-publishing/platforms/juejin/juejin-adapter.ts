import type { Page } from 'playwright-core'
import type { ArticlePublishingState } from '../../../../shared/article-publishing/article-publishing-types'
import type { PublishingDraftListProbe, PublishingPageProbe } from '../../publishing-page-types'
import type {
  DispatchPermit,
  PlatformBodyVerifyResult,
  PlatformBodyWriteInput,
  PlatformImageUploadInput,
  PlatformPublishingAdapter,
} from '../../publishing-platform-contract'
import { uploadJuejinImage, writeJuejinBody } from './juejin-body-input'
import { JuejinPublishingAdapter } from './juejin-publishing-adapter'

export class JuejinPlatformAdapter implements PlatformPublishingAdapter {
  readonly platformId = 'juejin' as const
  private readonly inner = new JuejinPublishingAdapter()

  probe(
    page: Page,
    fields?: ArticlePublishingState['fields'],
    draftId?: string,
  ): Promise<PublishingPageProbe> {
    return this.inner.probe(page, fields, draftId)
  }

  probeDraftList(page: Page): Promise<PublishingDraftListProbe> {
    return this.inner.probeDraftList(page)
  }

  verifyBody(page: Page, html: string): Promise<PlatformBodyVerifyResult> {
    return this.inner.verifyBody(page, html)
  }

  writeBody(
    page: Page,
    input: PlatformBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown>> {
    return writeJuejinBody(page, input, permit)
  }

  uploadImage(
    page: Page,
    input: PlatformImageUploadInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown>> {
    return uploadJuejinImage(page, input, permit)
  }
}
