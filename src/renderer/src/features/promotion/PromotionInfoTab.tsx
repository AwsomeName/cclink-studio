import { WritingPage } from './WritingPage'
import { SubmissionRecords } from './SubmissionRecords'
import { AssetLibraryTab } from './AssetLibraryTab'
import { promotionPage, type PromotionPage } from './promotion-stages'
import { TopicTab } from './TopicTab'
import './promotion.css'

export function PromotionInfoTab({ stage }: { stage?: PromotionPage }) {
  const info = promotionPage(stage)
  if (!info) return null
  if (info.id === 'drafts') return <WritingPage />
  if (info.id === 'publish') return <SubmissionRecords />
  if (info.id === 'assets') return <AssetLibraryTab />
  if (info.id === 'topics') return <TopicTab />
}
