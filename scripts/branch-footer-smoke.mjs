import assert from 'node:assert/strict'

export const longPrompt =
  '记住城市是杭州。不使用工具。请按顺序列出杭州的 36 个景点，每个单独一行，用 Markdown 编号列表，每行写一句简短介绍，首行写杭州。'

export async function checkFooter(page, reply) {
  await page.mouse.move(2, 2)
  await reply.evaluate((row) => row.scrollIntoView({ block: 'end' }))
  await page.waitForTimeout(250)
  const button = reply.getByRole('button', { name: '从这里新建分支' })
  const metrics = await button.evaluate((el) => {
    const row = el.closest('.agent-message')
    const pane = row.closest('.agent-messages').getBoundingClientRect()
    const b = el.getBoundingClientRect()
    const group = el.closest('.message-actions')
    return {
      long: row.getBoundingClientRect().height > pane.height,
      hover: row.matches(':hover,:focus-within'),
      opacity: Number(getComputedStyle(group).opacity) * Number(getComputedStyle(el).opacity),
      inside:
        b.top >= pane.top &&
        b.bottom <= pane.bottom &&
        b.left >= pane.left &&
        b.right <= pane.right,
      hit: el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
      actions: Array.from(group.querySelectorAll('button'), (button) => button.ariaLabel),
    }
  })
  console.log('Long reply footer', metrics)
  assert(metrics.long && !metrics.hover && metrics.inside && metrics.hit && metrics.opacity > 0.4)
  assert.deepEqual(metrics.actions, ['复制整条消息', '朗读此消息', '从这里新建分支'])
  return button
}
