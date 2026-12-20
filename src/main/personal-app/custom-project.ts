import { join, dirname } from 'node:path'
import { mkdir, realpath, lstat, writeFile, readdir } from 'node:fs/promises'
import { z } from 'zod'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { CustomRequest, CustomStatus } from '../../shared/ipc/personal-app'
import { GitExecutor } from '../git-backup/git-executor'
import { ProjectProblem, checkGit, digest, initGit, missing, sources } from './personal-project'
import { compile } from './personal-view'

export type CustomHost = Partial<Pick<CclinkStudioRuntimeState, 'browserManager'>> &
  Pick<
    CclinkStudioRuntimeState,
    'gitBackupService' | 'gitWorkspaceService' | 'agentBridge' | 'editorModule'
  >
export type LocalChoice = {
  project?: boolean
  id: string
  initialReview?: boolean
  enabled: boolean
  approved: string
  branch: string
  head: string
  origin: string
}
export const appGuide = `这是独立的自定义空间。只用 React，不联网、不装包、不能直接访问文件。App.tsx 导出静态 export const space = {version:1,home:'custom:home',calendar:false,pages:[{id:'custom:home',label:'首页'}]}，页面 id 仅 custom: 加小写英文数字及连字符；新增页面须加到 pages。默认导出组件 App({studio,page}) 按 page 分支，页面内容彼此独立。CSS 写在根目录 style.css 自动载入。
表单修改时调用 studio.setDirty(true)，提供明确的保存或取消编辑入口。只改首页标题对齐时只改 展示.ts 的 align 字段，可取 left,center,right。该文件严格为 export default {"align":"left"}，用双引号，宿主仅在首页对 h1 生效。
要展示或保存实际资料，创建或修改 资料.ts，严格写 export default [{"path":"资料/组会记录.md","write":false}]。路径只能是资料/下的单个 md、txt 或 json，使用双引号的 JSON。资料内容由 Studio 在授权后自动更新，组件用 studio.files["资料/组会记录.md"]?.content 读取字符串，缺失时给出提示。明确要求保存时才申请 write:true，点击保存调用 await studio.writeFile(path, string, studio.files[path].hash)，不要在挂载时写入。不要使用 studio.data 或 studio.save。表单保存后 studio.setDirty(false)。不需要资料时只用示例或临时状态。不要覆盖未要求修改的部分。`
const grant = z
  .object({
    path: z.string().regex(/^资料\/[\p{L}\p{N} _-]{1,100}\.(md|txt|json)$/u),
    write: z.boolean(),
  })
  .strict()
const presentation = z.object({ align: z.enum(['left', 'center', 'right']) }).strict()
const appTemplate = `export const space = { version: 1, home: 'custom:home', calendar: false, pages: [{ id: 'custom:home', label: '首页' }] }

export default function App({studio, page}) {
  return <main><h1>空间首页</h1><p>本地 Git 已初始化。用右侧的空间定制 Agent 设计你的第一个页面。</p></main>
}
`
export function template(name: string) {
  return {
    'App.tsx': appTemplate.replace('>空间首页<', () => '>{' + JSON.stringify(name) + '}<'),
    '展示.ts': 'export default {"align":"left"}\n',
    '资料.ts': 'export default []\n',
    'style.css': `body{margin:0;color:#ddd;background:#1f1f1f;font:14px/1.7 -apple-system,system-ui,sans-serif}main{max-width:960px;margin:auto;padding:32px 7%}h1{font-size:25px}p{opacity:.8}table{width:100%;border-collapse:collapse}td,th{padding:10px;text-align:left;border-bottom:1px solid #8885}button,input,textarea{font:inherit;color:inherit;background:#8882;border:1px solid #8885;border-radius:4px;padding:5px 9px}button{cursor:pointer}html[data-theme="light"] body{color:#333;background:#fff}`,
  }
}
export const sourceHash = (files: Record<string, string>) =>
  digest(
    JSON.stringify(
      Object.fromEntries(
        Object.keys(files)
          .sort()
          .map((k) => [k, files[k]]),
      ),
    ),
  )
export async function buildCustom(files: Record<string, string>) {
  function declaration(key: string, fallback: unknown) {
    if (files[key] === undefined) return fallback
    try {
      return JSON.parse(files[key].replace(/^\s*export\s+default\s+/, '').replace(/;\s*$/, ''))
    } catch {
      throw new ProjectProblem(key + ' 需要静态 JSON')
    }
  }
  const permissions = z.array(grant).max(12).safeParse(declaration('资料.ts', []))
  const style = presentation.safeParse(declaration('展示.ts', { align: 'left' }))
  if (
    !permissions.success ||
    new Set(permissions.data.map((p) => p.path)).size !== permissions.data.length
  )
    throw new ProjectProblem('请检查 资料.ts 中的文件路径和读写权限')
  if (!style.success) throw new ProjectProblem('展示.ts 只支持 align 为 left、center 或 right')
  const code = { ...files }
  delete code['展示.ts']
  delete code['资料.ts']
  const result = await compile(code, true)
  const layout = result.layout ?? {
    version: 1 as const,
    home: 'custom:home' as const,
    calendar: false,
    pages: [{ id: 'custom:home' as const, label: '首页' }],
  }
  if (
    layout.pages.some(
      (p) =>
        !p.id.startsWith('custom:') ||
        ['个性化设置', '源代码管理', '终端', '设置'].includes(p.label ?? ''),
    )
  )
    throw new ProjectProblem('自定义空间只允许独立业务页面，页面 ID 须以 custom: 开头')
  return {
    layout,
    output: result.output,
    align: style.data.align,
    permissions: permissions.data,
    executable: sourceHash({ ...code, '资料.ts': JSON.stringify(permissions.data) }),
  }
}
export async function seedCustom(root: string, name: string) {
  const dir = join(root, '应用')
  await mkdir(dir, { recursive: true })
  if ((await realpath(dir)) !== dir || (await readdir(dir)).some((n) => n !== '前端'))
    throw new ProjectProblem('应用目录已有文件或是链接，未覆盖')
  const files = template(name)
  await buildCustom(files)
  for (const [key, value] of Object.entries(files)) {
    if ((await realpath(dir)) !== dir) throw new ProjectProblem('应用目录已变化')
    await writeFile(join(dir, key), value, { flag: 'wx' })
  }
  await mkdir(join(root, '资料'), { recursive: true })
  const source = await sources(root)
  if (source.digest !== sourceHash(files)) throw new ProjectProblem('模板写入期间文件已变动')
  return source.digest
}
export async function gitVersion(root: string) {
  const git = new GitExecutor({ isolatedConfig: true, timeoutMs: 4000 })
  const ref = async (args: string[]) => (await git.run(root, args)).stdout.trim()
  const branch = await ref(['symbolic-ref', '--short', 'HEAD']).catch(() => 'HEAD')
  const head = await ref(['rev-parse', '--verify', 'HEAD']).catch(async (e) => {
    if (branch === 'HEAD' || (await ref(['for-each-ref', '--count=1', 'refs/heads']))) throw e
    return ''
  })
  return { branch, head }
}
export async function customParent(spaces: WorkspaceStateService) {
  return join(dirname(await spaces.personalRootPath()), '自定义空间')
}
const absent = (err: unknown) => {
  if (!missing(err)) throw err
}
export async function createCustom(
  spaces: WorkspaceStateService,
  host: CustomHost,
  input: Extract<CustomRequest, { action: 'create' }>,
): Promise<CustomStatus> {
  const { name, source } = input
  const parent = await customParent(spaces)
  const root = join(parent, name)
  const git = new GitExecutor({ isolatedConfig: true, timeoutMs: 8000 })
  if (!(await git.detect()).available) throw new ProjectProblem('请先安装 Git')
  for (const path of [dirname(parent), parent]) {
    await mkdir(path, { recursive: true })
    if ((await realpath(path)) !== path) throw new ProjectProblem('空间父目录不能是链接')
  }
  if (!(await checkGit(parent, git)).canInit)
    throw new ProjectProblem('自定义空间不能嵌套在其他 Git 仓库中')
  const backup = host.gitBackupService
  if (source.kind === 'remote') {
    const account = await backup?.getAccountStatus()
    if (!account?.tokenConfigured || account.username !== source.account)
      throw new ProjectProblem('请先在设置中核对 GitHub 账号')
  }
  const pendingKey = 'pending:create:' + root
  const previous = await spaces.customChoices.read(pendingKey)
  const target = await lstat(root).catch(absent)
  const expected =
    source.kind === 'remote'
      ? 'https://github.com/' + source.account + '/' + source.repo + '.git'
      : ''
  const pending = previous ? JSON.parse(previous) : null
  if (target) {
    if (
      !expected ||
      !pending ||
      pending.url !== expected ||
      target.dev !== pending.dev ||
      target.ino !== pending.ino ||
      !target.isDirectory() ||
      (await realpath(root)) !== root
    )
      throw new ProjectProblem('同名目录已存在，请换一个空间名称')
    if (!pending.confirmed)
      throw new ProjectProblem(
        '上次建仓未确认，未重复创建。请在 GitHub 核对 ' +
          expected +
          '，已有仓库请改用导入。本机目录已保留 ' +
          root,
      )
    if (!(await checkGit(root, git)).git || (await sources(root)).digest !== pending.hash)
      throw new ProjectProblem('本地模板或 Git 已变化，请核对 ' + root + ' 和 ' + expected)
  } else {
    if (pending) throw new ProjectProblem('上次操作的目录已改变，未重复创建。请核对 ' + pending.url)
    await mkdir(root)
  }
  const choice: LocalChoice = {
    id: '',
    origin: '',
    branch: 'main',
    head: '',
    enabled: false,
    approved: '',
  }
  let stage = '初始化本地 Git'
  try {
    if ((await realpath(root)) !== root) throw new ProjectProblem('工作空间路径已变化')
    if (source.kind === 'import') {
      stage = '下载失败，请核对地址、认证和默认分支'
      if (!host.gitWorkspaceService) throw new ProjectProblem('Git 服务尚未就绪')
      const result = await host.gitWorkspaceService.cloneCustomSpace(root, source)
      choice.initialReview = true
      choice.origin = result.remoteUrl
      choice.branch = result.branch
      choice.head = result.head
      // Never trust a repository-supplied local identity or links to host state.
      for (const dir of ['.cclink-studio', '应用', '资料']) {
        const file = join(root, dir)
        if ((await lstat(file).catch(absent))?.isSymbolicLink())
          throw new ProjectProblem(dir + ' 不能是链接')
      }
      if (await lstat(join(root, '.cclink-studio', 'project.json')).catch(absent))
        throw new ProjectProblem('仓库包含本机身份文件，不能导入')
    } else {
      if (pending) choice.approved = pending.hash
      else {
        await initGit(root)
        stage = '创建模板'
        choice.approved = await seedCustom(root, name)
      }
      choice.enabled = true
      if (source.kind === 'remote') {
        stage = '新建私有仓库，请在 GitHub 核对结果'
        if (!pending) {
          const { dev, ino } = await lstat(root)
          const record = { url: expected, dev, ino, hash: choice.approved }
          await spaces.customChoices.set(pendingKey, JSON.stringify(record))
          const result = await backup!.createPrivateRepository(source.repo, true, source.account)
          if (!result.success || !result.cloneUrl)
            throw new ProjectProblem(
              (result.error || '请核对 GitHub 权限和仓库名') + ' · ' + expected,
            )
          if (result.cloneUrl.toLowerCase() !== expected.toLowerCase())
            throw new ProjectProblem('返回地址与所选仓库不一致，请核对 GitHub 账号')
          choice.origin = result.cloneUrl
          await spaces.customChoices.set(
            pendingKey,
            JSON.stringify({ ...record, confirmed: result.cloneUrl }),
          )
        } else choice.origin = pending.confirmed
        stage = '验证并连接远端'
        await bindPrivateOrigin(root, git, backup!, choice.origin)
      }
    }
    stage = '登记本机工作空间'
    if (!(await checkGit(root, git)).git) throw new ProjectProblem('不是独立的本地仓库')
    await spaces.getSnapshot(root)
    const id = await spaces.getLocalProjectId(root)
    if (!id) throw new ProjectProblem('无法建立本机身份')
    await spaces.verifyLocalIdentity(root, id)
    choice.id = id
    await spaces.customChoices.set(root, JSON.stringify(choice))
    if (source.kind === 'remote') await spaces.customChoices.set(pendingKey, '')
    return {
      root,
      origin: choice.origin,
      branch: choice.branch,
      head: choice.head,
      enabled: choice.enabled,
    }
  } catch (e) {
    throw new ProjectProblem(
      (e instanceof ProjectProblem ? e.message : stage + '未完成') +
        '。已保留 ' +
        root +
        (choice.origin ? ' · ' + choice.origin : ''),
    )
  }
}

export async function bindPrivateOrigin(
  root: string,
  git: GitExecutor,
  backup: NonNullable<CustomHost['gitBackupService']>,
  address: string,
  verify?: () => Promise<void>,
) {
  await backup.assertPrivateRepository(address)
  await verify?.()
  if (!(await git.run(root, ['remote'])).stdout.trim())
    await git.run(root, ['remote', 'add', 'origin', address])
  const origin = async (flags: string[]) =>
    (await git.run(root, ['remote', 'get-url', ...flags, '--all', 'origin'])).stdout.trim()
  if ((await origin([])) !== address || (await origin(['--push'])) !== address)
    throw new ProjectProblem('origin 未成功绑定')
  // A freshly created remote has no tracking ref yet. Configure the destination
  // for the explicit first push without inventing a ref or uploading anything.
  const version = await gitVersion(root)
  if (version.head || version.branch !== 'main')
    throw new ProjectProblem('本地分支已变化，请核对仓库')
  for (const [key, value] of [
    ['branch.main.remote', 'origin'],
    ['branch.main.merge', 'refs/heads/main'],
  ]) {
    const setting = await git.run(root, ['config', '--local', '--get-all', key]).catch(() => null)
    if (setting && setting.stdout.trim() !== value)
      throw new ProjectProblem('上游配置已变化，未覆盖本地设置')
    if (!setting) await git.run(root, ['config', '--local', key, value])
  }
}
