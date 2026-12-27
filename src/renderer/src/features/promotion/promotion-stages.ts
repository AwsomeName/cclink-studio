import { writingTabSchema, type WritingTabRef } from '@shared/promotion-writing'

/** Stages with a dedicated promotion tab include a description. */
export const promotionStages = [
  {
    id: 'topics',
    label: '选题与排期',
    description: '整理本项目要写的主题、目标读者和计划发布时间。',
  },
  { id: 'drafts', label: '稿件', description: '按主题与平台写稿' },
  { id: 'publish', label: '发布', description: '全部投稿记录' },
  {
    id: 'assets',
    label: '素材与产品资料',
    description: '集中查找稿件引用的图片、产品说明和版本资料。',
  },
  {
    id: 'insights',
    label: '效果与 SEO/GEO 洞察',
    description: '查看文章传播效果，以及内容在搜索引擎和 AI 回答中的可见度。',
    unavailable: '暂未接入效果数据、搜索排名或 AI 引用分析。',
  },
] as const

type Stage = (typeof promotionStages)[number]
export type PromotionStage = Stage['id']
export type PromotionPage = Extract<Stage, { description: string }>['id']

export function promotionPage(id: unknown) {
  return promotionStages.find(
    (stage): stage is Extract<Stage, { description: string }> =>
      stage.id === id && 'description' in stage,
  )
}

export function validPromotion(stage: unknown, writing?: WritingTabRef) {
  return (
    promotionPage(stage) &&
    (writing === undefined || (stage === 'drafts' && writingTabSchema.safeParse(writing).success))
  )
}
