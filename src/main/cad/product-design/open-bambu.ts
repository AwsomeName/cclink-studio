import { join } from 'node:path'
import { lockedStep, type BambuResult } from '../../../shared/cad/speaker-fit'
import type { AdoptedVersion } from '../../../shared/cad/product-design/design-data'
import type { ExternalToolService } from '../../external-tools/external-tool-service'
import { openWithMacApplication } from '../../external-tools/mac-application'
import type { FileService } from '../../fs/file-service'
import { LocalProjectFiles, projectRef } from '../../fs/local-project-files'
import { fileHash, type ProjectFileSource } from '../../fs/project-file-source'
import { stepLimit } from '../remote-step-conversion'
import { designGuard, designRelative, manifestLimit, parseDesign } from './design-source'

export class BambuOpenService {
  constructor(
    private files: FileService,
    private tools: Pick<ExternalToolService, 'check'>,
    private launch = openWithMacApplication,
  ) {}

  async open(
    source: ProjectFileSource,
    path: string,
    file: string,
    input: AbortSignal,
    expected?: AdoptedVersion,
  ): Promise<BambuResult> {
    if (!(source instanceof LocalProjectFiles)) throw Error('只能打开本地项目的锁定版本')
    const signal = source.scope(input)
    const root = source.project.ref.path
    const check = () => {
      designGuard(source, signal)
      if (this.files.getCurrentAccessRoot() !== root) throw Error('工作区已改变，请重新选择版本')
    }
    check()
    const manifest = designRelative(source, path)
    if (
      !/^产品设计\/[^/]+\/design\.json$/.test(manifest) ||
      !lockedStep.shape.file.safeParse(file).success
    )
      throw Error('请指定当前项目内的零件目录和已锁定的 Vn.step')
    const step = manifest.slice(0, -'design.json'.length) + file
    const label = step.slice('产品设计/'.length)
    // 打开结果只进诊断日志，不写项目文件。
    const result = (
      state: BambuResult['state'],
      message: string,
      detail: Record<string, unknown> = {},
    ): BambuResult => {
      const log = state === 'accepted' ? console.info : console.warn
      log('[BambuOpen]', { state, step, ...detail })
      return { kind: 'openBambu', state, message }
    }
    const entry = (bytes: Buffer) => {
      const matches = parseDesign(bytes).data.versions.filter((v) => v.file === file)
      if (matches.length !== 1) throw Error('版本未锁定或不唯一')
      return matches[0]
    }
    const meta = { path: manifest, maxBytes: manifestLimit }
    // 界面带回选中时的版本身份，工具按本轮工作区清单固定同一组字段。
    let target: AdoptedVersion
    try {
      await this.files.assertWorkspaceFileAccess(root, path)
      target =
        expected ?? entry((await source.readGroup([meta], manifestLimit, signal)).get(manifest)!)
    } catch {
      check()
      return result('invalid', '未找到唯一的锁定版本 ' + label, { reason: 'VERSION_NOT_LOCKED' })
    }
    const app = await this.tools.check('bambu-studio')
    check()
    try {
      await this.files.assertWorkspaceFileAccess(root, join(root, step))
      check()
      // 作为同一组读取并复核文件身份，防止应用检测期间替换清单或 STEP。
      const group = await source.readGroup(
        [meta, { path: step, maxBytes: stepLimit }],
        manifestLimit + stepLimit,
        signal,
      )
      const version = entry(group.get(manifest)!)
      if (
        target.file !== file ||
        version.revision !== target.revision ||
        version.hash !== target.hash
      )
        return result('invalid', label + ' 的锁定版本已变化，请重新加载零件。', {
          reason: 'VERSION_CHANGED',
        })
      if (fileHash(group.get(step)!) !== version.hash)
        return result('invalid', label + ' 与已锁定的文件不一致，请恢复文件后重新选择。', {
          reason: 'HASH_MISMATCH',
        })
    } catch (error) {
      check()
      return result('invalid', '找不到 ' + label + ' 或文件已变化，请恢复文件后重新选择。', {
        reason: 'FILE_MISSING',
        cause: String(error),
      })
    }
    check()
    if (app.state !== 'ready' || !app.path)
      return result(
        'unavailable',
        app.detail || '未检测到可用的 Bambu Studio，请检查安装后重新选择。',
        { app: app.state },
      )
    try {
      await this.launch(app.path, join(source.project.root, step), signal)
      return result(
        'accepted',
        '系统已受理打开 ' + label + ' 的请求，请在 Bambu Studio 中确认模型。',
        { app: app.path, code: 0 },
      )
    } catch (error) {
      signal.throwIfAborted()
      const cause = error as { killed?: boolean; code?: number | string; stderr?: string }
      const detail = { app: app.path, code: cause?.code, stderr: cause?.stderr?.slice(0, 2000) }
      // 首次启动可能等待系统检查。超时只说明没有等到答复，不能断言未打开。
      if (cause?.killed)
        return result(
          'failed',
          '系统响应超时，无法确认是否已打开 ' +
            label +
            '。请先查看 Bambu Studio，没有出现模型时再重试。',
          { ...detail, reason: 'TIMEOUT' },
        )
      const said = cause?.stderr?.match(/Code=-?\d+ "([^"]{1,200})"/)?.[1]
      const reason = cause?.code ? '系统返回错误 ' + cause.code : '打开请求失败'
      return result(
        'failed',
        reason +
          (said ? '（' + said + '）' : '') +
          '，未能打开 ' +
          label +
          '。请检查 Bambu Studio 能否正常启动，然后重试。',
        detail,
      )
    }
  }

  async openForAgent(
    root: string,
    partDir: string,
    file: string,
    signal = new AbortController().signal,
  ) {
    if (!/^产品设计\/[^/]+$/.test(partDir) || /\/(?:\.|\.\.)$/.test(partDir))
      throw Error('请指定当前项目内的零件目录，例如 产品设计/底座')
    const source = new LocalProjectFiles(projectRef(root), this.files)
    try {
      const result = await this.open(source, join(root, partDir, 'design.json'), file, signal)
      if (result.state !== 'accepted') throw Error(result.message)
      return result
    } finally {
      source.dispose()
    }
  }
}
