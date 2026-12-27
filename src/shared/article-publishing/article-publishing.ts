import type { InspectManuscriptInput, Manuscript } from './submission'
import { defineIpcCall } from '../ipc/contract'
import type { WebAffair, WebAffairOperationResult } from '../web-affairs/web-affair-types'
import type {
  ReduceArticlePublishingTagsInput,
  ArticlePublishingApiContract,
  ArticlePublishingSourcePreview,
  CreateArticlePublishingTaskInput,
  InspectArticlePublishingSourceInput,
  ManageArticlePublishingRuntimeInput,
  ResolveArticlePublishingAssetInput,
  StartArticlePublishingTaskInput,
  StartArticlePublishingTaskResult,
} from './article-publishing-types'

export const articlePublishingIpc = {
  reduceTags: defineIpcCall<
    [ReduceArticlePublishingTagsInput],
    WebAffairOperationResult<WebAffair>
  >('articlePublishing:reduceTags', 'workspace'),
  verifyPublishedResult: defineIpcCall<
    [ManageArticlePublishingRuntimeInput],
    WebAffairOperationResult<WebAffair>
  >('articlePublishing:verifyPublishedResult', 'workspace'),
  inspectManuscript: defineIpcCall<[InspectManuscriptInput], WebAffairOperationResult<Manuscript>>(
    'articlePublishing:inspectManuscript',
    'workspace',
  ),
  inspectSource: defineIpcCall<
    [InspectArticlePublishingSourceInput],
    WebAffairOperationResult<ArticlePublishingSourcePreview>
  >('articlePublishing:inspectSource', 'workspace'),
  createTask: defineIpcCall<
    [CreateArticlePublishingTaskInput],
    WebAffairOperationResult<WebAffair>
  >('articlePublishing:createTask', 'workspace'),
  startTask: defineIpcCall<
    [StartArticlePublishingTaskInput],
    WebAffairOperationResult<StartArticlePublishingTaskResult>
  >('articlePublishing:startTask', 'workspace'),
  checkRuntime: defineIpcCall<
    [ManageArticlePublishingRuntimeInput],
    WebAffairOperationResult<WebAffair>
  >('articlePublishing:checkRuntime', 'workspace'),
  continueRuntime: defineIpcCall<
    [ManageArticlePublishingRuntimeInput],
    WebAffairOperationResult<WebAffair>
  >('articlePublishing:continueRuntime', 'workspace'),
  terminateRuntime: defineIpcCall<
    [ManageArticlePublishingRuntimeInput],
    WebAffairOperationResult<WebAffair>
  >('articlePublishing:terminateRuntime', 'workspace'),
  resolveAsset: defineIpcCall<
    [ResolveArticlePublishingAssetInput],
    WebAffairOperationResult<WebAffair>
  >('articlePublishing:resolveAsset', 'workspace'),
} as const

export type { ArticlePublishingApiContract }
