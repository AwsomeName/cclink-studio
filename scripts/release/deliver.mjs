import { delivery, printDeliveryStatus } from './delivery.mjs'

async function main([action, ...args]) {
  const repo = delivery()
  if (action === '--status' && !args.length) return printDeliveryStatus(repo.status())
  if (action === '--isolate' && args.length === 1) return console.log(repo.isolate(args[0]))
  if (action === '--plan' && args[0] === '--') {
    const { base, tree, paths, checks } = repo.snapshot(args.slice(1))
    return console.log({ base, tree, paths, releaseChecks: checks })
  }
  if (action === '--repair') action = args.shift()
  if (action !== '-m' || args[1] !== '--')
    throw Error('开发只提交本地 main。同步、推送、CI 修复和发版由独立发版会话负责。')
  const sha = await repo.commitLocal(args[0], args.slice(2))
  console.log('已提交本地 main，未推送', sha)
}
const args = process.argv.slice(2)
main(args[0] === '--' ? args.slice(1) : args).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
