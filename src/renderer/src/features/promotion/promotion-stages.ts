import { writingTabSchema, type WritingTabRef } from '@shared/promotion-writing'

export const promotionStages = [
  { id: 'assets', label: '素材与产品资料库' },
  { id: 'topics', label: '选题与排期' },
  { id: 'drafts', label: '主题多平台写稿' },
  { id: 'publish', label: '分平台投稿管理' },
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
