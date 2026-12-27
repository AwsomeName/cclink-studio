import { WritingPage } from './WritingPage'
import { SubmissionRecords } from './SubmissionRecords'
import { AssetLibraryTab } from './AssetLibraryTab'
import { useLayoutEffect } from 'react'
import { useUIStore } from '../../stores/ui-store'
import { promotionPage, type PromotionPage } from './promotion-stages'
import { TopicTab } from './TopicTab'
import './promotion.css'

export function PromotionInfoTab({ stage }: { stage?: PromotionPage }) {
  const info = promotionPage(stage)
  // Follow a reactivated workbench tab without taking over the editor on sidebar browsing.
  useLayoutEffect(() => {
    if (info && info.id !== 'drafts') useUIStore.getState().setPromotionStage(info.id)
  }, [info])
  if (!info) return null
  if (info.id === 'drafts') return <WritingPage />
  if (info.id === 'publish') return <SubmissionRecords />
  if (info.id === 'assets') return <AssetLibraryTab />
  if (info.id === 'topics') return <TopicTab />
}
