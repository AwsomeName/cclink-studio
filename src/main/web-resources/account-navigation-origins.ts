export function accountNavigationOrigins(origin: string): string[] {
  const bilibili = [
    'https://passport.bilibili.com',
    'https://t.bilibili.com',
    'https://space.bilibili.com',
  ]
  const xiaohongshu = ['https://www.xiaohongshu.com', 'https://creator.xiaohongshu.com']
  if (bilibili.includes(origin)) return bilibili
  const zhihu = ['https://www.zhihu.com', 'https://zhuanlan.zhihu.com']
  if (zhihu.includes(origin)) return zhihu
  return xiaohongshu.includes(origin) ? xiaohongshu : [origin]
}
