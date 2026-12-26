import type { Page } from 'playwright-core'
import type {
  DispatchPermit,
  PlatformBodyWriteInput,
  PlatformPublishingAdapter,
} from '../../publishing-platform-contract'
import { pasteZhihuFormattedBody } from './zhihu-body-input'
import { ZhihuPublishingAdapter } from './zhihu-publishing-adapter'

export class ZhihuPlatformAdapter implements PlatformPublishingAdapter {
  readonly platformId = 'zhihu' as const
  private readonly inner = new ZhihuPublishingAdapter()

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
    return pasteZhihuFormattedBody(page, input.selector, input.text, permit)
  }
}
