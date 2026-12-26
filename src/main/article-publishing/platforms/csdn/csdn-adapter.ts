import type { Page } from 'playwright-core'
import type { PublishingDraftListProbe, PublishingPageProbe } from '../../publishing-page-types'
import type {
  DispatchPermit,
  InitialDraftSaveSession,
  PlatformBodyVerifyResult,
  PlatformFrameBodyWriteInput,
  PlatformPublishingAdapter,
} from '../../publishing-platform-contract'
import { writeCsdnFrameBody } from './csdn-body-input'
import { observeCsdnInitialDraftSave } from './csdn-initial-draft-save'
import { CsdnPublishingAdapter } from './csdn-publishing-adapter'

export class CsdnPlatformAdapter implements PlatformPublishingAdapter {
  readonly platformId = 'csdn' as const
  private readonly inner = new CsdnPublishingAdapter()

  probe(page: Page): Promise<PublishingPageProbe> {
    return this.inner.probe(page)
  }

  probeDraftList(page: Page): Promise<PublishingDraftListProbe> {
    return this.inner.probeDraftList(page)
  }

  verifyBody(page: Page, html: string): Promise<PlatformBodyVerifyResult> {
    return this.inner.verifyBody(page, html)
  }

  writeFrameBody(
    page: Page,
    input: PlatformFrameBodyWriteInput,
    permit: DispatchPermit,
  ): Promise<Record<string, unknown>> {
    return writeCsdnFrameBody(page, input, permit)
  }

  openInitialDraftSaveSession(page: Page, expectedTitle: string): InitialDraftSaveSession {
    return observeCsdnInitialDraftSave(page, expectedTitle)
  }
}
