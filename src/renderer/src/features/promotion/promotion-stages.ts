import { writingTabSchema, type WritingTabRef } from '@shared/promotion-writing'

export const promotionStages = [
  { id: 'assets', panelId: 'promotion-assets', name: '素材库', label: '素材与产品资料库' },
  { id: 'topics', panelId: 'promotion-topics', name: '选题排期', label: '选题与排期' },
  { id: 'drafts', panelId: 'promotion-writing', name: '多平台写稿', label: '主题多平台写稿' },
  { id: 'publish', panelId: 'promotion-publish', name: '投稿管理', label: '分平台投稿管理' },
] as const

export type PromotionStage = (typeof promotionStages)[number]['id']
export type PromotionPage = PromotionStage

export function promotionPage(id: unknown) {
  return promotionStages.find((stage) => stage.id === id)
}

export function validPromotion(stage: unknown, writing?: WritingTabRef) {
  return (
    !!promotionPage(stage) &&
    (writing === undefined || (stage === 'drafts' && writingTabSchema.safeParse(writing).success))
  )
}

export type PromotionPanel = (typeof promotionStages)[number]['panelId']
export function promotionPanel(panel: unknown) {
  return promotionStages.find((stage) => stage.panelId === panel)
}
export function panelForStage(stage: PromotionStage) {
  return promotionPage(stage)!.panelId
}
