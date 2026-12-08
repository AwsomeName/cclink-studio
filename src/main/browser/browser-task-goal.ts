/** 卡片只展示用户目标。缺少原文时使用调用方的操作名称。 */
export function browserTaskGoal(raw: string | undefined, fallback: string): string {
  return (raw?.trim() || fallback.trim()).replace(/\s+/g, ' ').slice(0, 200)
}
