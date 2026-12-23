import { setTimeout as delay } from 'node:timers/promises'
import { delivery, printDeliveryStatus } from './delivery.mjs'
import { command } from './source-checks.mjs'
import { verifyMac } from './verify-mac.mjs'

async function reportCi(sha, repo) {
  for (let i = 0; i < 6; i++) {
    const runs = JSON.parse(
      command('gh', [
        'run',
        'list',
        '--repo',
        'AwsomeName/cclink-studio',
        '--workflow',
        'ci.yml',
        '--event',
        'push',
        '--branch',
        'main',
        '--commit',
        sha,
        '--json',
        'url,status,conclusion,headSha',
      ]),
    )
    const run = runs.find((item) => item.headSha === sha)
    if (run) {
      repo.noteCi(run)
      console.log('Ubuntu CI', sha, run.url, run.status, run.conclusion)
      if (run.status === 'completed' && run.conclusion !== 'success')
        throw Error('Ubuntu CI 未通过 ' + run.url)
      return
    }
    await delay(3000)
  }
  throw Error('未查到对应 main CI，请核对 ' + sha)
}

async function main([action, ...args]) {
  const repo = delivery()
  if (action === '--status' && !args.length) return printDeliveryStatus(repo.status())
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
      '用法 pnpm deliver -- [--repair] -m "说明" -- 文件… 或 --plan -- 文件… / --status / --resume / --isolate 名称',
    )
  console.log('已同步 main', sha)
  const [ci, mac] = await Promise.allSettled([
    reportCi(sha, repo),
    verifyMac(sha, true, { queued: true }),
  ])
  if (mac.status === 'rejected') throw mac.reason
  if (mac.value === 'superseded')
    return console.log('Mac 检查已由更新的 main 提交接替，本次未登记通过', sha)
  if (ci.status === 'rejected') throw ci.reason
  await reportCi(sha, repo)
}
const args = process.argv.slice(2)
main(args[0] === '--' ? args.slice(1) : args).catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
