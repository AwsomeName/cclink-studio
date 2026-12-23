import { setTimeout as delay } from 'node:timers/promises'
import { delivery, printDeliveryStatus } from './delivery.mjs'
import { schedule } from './verification-job.mjs'

async function main([action, ...args]) {
  const repo = delivery(process.cwd(), { schedule, batchMs: 10000 })
  if (action === '--status' && (!args.length || (args.length === 1 && args[0] === '--refresh')))
    return printDeliveryStatus(repo.status({ refreshCi: args.length === 1 }))
  if (action === '--isolate' && args.length === 1) return console.log(repo.isolate(args[0]))
  if (action === '--plan' && args[0] === '--') {
    const { base, tree, paths, checks } = repo.snapshot(args.slice(1))
    return console.log({ base, tree, paths, checks })
  }
  let sha
  const repair = action === '--repair'
  if (repair) action = args.shift()
  if (!repair && action === '--resume' && !args.length) sha = await repo.resume()
  else if (action === '-m' && args[1] === '--')
    sha = await repo.submit(args[0], args.slice(2), { repair })
  else
    throw Error(
      '用法 pnpm deliver -- [--repair] -m "说明" -- 文件… 或 --plan -- 文件… / --status [--refresh] / --resume / --isolate 名称',
    )
  console.log('已同步 main', sha)
  let result = repo.progress(sha)
  for (let i = 0; i < 20 && !result.ci && result.verification?.state === 'running'; i++) {
    await delay(1000)
    result = repo.progress(sha)
  }
  console.log(
    '推送批次',
    result.sha,
    'Ubuntu CI',
    result.ci ?? '待获取',
    '后台验证',
    result.verification,
  )
  if (
    !result.verification ||
    ['failure', 'interrupted'].includes(result.verification.state) ||
    result.verification.mac === 'failure' ||
    result.verification.ci === 'failure'
  )
    throw Error('本批次验证异常，先查 --status --refresh，禁止重复提交')
  console.log('用 pnpm deliver -- --status --refresh 查看进度，未完成的检查不算通过')
}
const args = process.argv.slice(2)
main(args[0] === '--' ? args.slice(1) : args).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
