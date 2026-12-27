import { WritingPage } from './WritingPage'
import { SubmissionRecords } from './SubmissionRecords'
import { AssetLibraryTab } from './AssetLibraryTab'
import { ActivityPromotionIcon } from '../../components/activity-bar/activity-bar-icons'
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
  return (
    <main className="promotion-page">
      <div>
        <ActivityPromotionIcon size={18} />
        项目宣发 · 环节说明
      </div>
      <h1>{info.label}</h1>
      <p>{info.description}</p>
      <p>{info.unavailable}</p>
    </main>
  )
}
