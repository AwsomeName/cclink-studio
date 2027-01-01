import { WritingPage } from './WritingPage'
import { SubmissionRecords } from './SubmissionRecords'
import { AssetLibraryTab } from './AssetLibraryTab'
import { promotionPage, type PromotionPage } from './promotion-stages'
import { TopicTab } from './TopicTab'
import './promotion.css'

export function PromotionInfoTab({ tabId, stage }: { tabId: string; stage?: PromotionPage }) {
  const info = promotionPage(stage)
  if (!info) return null
  if (info.id === 'drafts') return <WritingPage tabId={tabId} />
  if (info.id === 'publish') return <SubmissionRecords tabId={tabId} />
  if (info.id === 'assets') return <AssetLibraryTab tabId={tabId} />
  if (info.id === 'topics') return <TopicTab tabId={tabId} />
}
