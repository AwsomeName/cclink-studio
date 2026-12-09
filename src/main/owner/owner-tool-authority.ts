import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { sameHome } from '../../shared/owner/affair'
import { parseOwnerConversation } from '../../shared/owner/profile'
import type { OwnerToolAuthority } from '../agent-core/tools/owner-tool-policy'
import type { ToolExecutionContext } from '../agent-core/tools/types'
import type { AffairDirectoryService } from './affair-directory'
import type { OwnerProfileService } from './owner-profiles'
import { canonicalDeskFiles } from './owner-desk-files'
import { resolveWritableSubdirs } from './owner-write-directories'

export async function ownerToolAuthority(
  context: ToolExecutionContext,
  profiles: OwnerProfileService,
  affairs: AffairDirectoryService,
  personal: () => Promise<string>,
  userData: string,
): Promise<OwnerToolAuthority> {
  const id = context.conversationId ?? ''
  const session = parseOwnerConversation(id)
  if (!session && !id.startsWith('owner-desk-')) throw Error('无效的 Bot 会话')
  const identity = context.ownerSession
  if (!identity || identity.affairId !== (session?.affairId ?? null))
    throw Error('当前运行缺少匹配的 Bot 身份')
  if (!session && (id !== 'owner-desk-' + identity.ownerId || !context.ownerDeskFiles))
    throw Error('主聊天缺少所属 Bot 的文件授权')
  const memoryOnly = !!session && !context.ownerExecutionId
  if (
    context.ownerExecutionId &&
    (!session || !/^[a-z]$/.test(session.mode) || identity.ownerId !== context.ownerExecutionId)
  )
    throw Error('执行会话的调度身份不符')
  const ownerId = z.string().uuid().parse(identity.ownerId)
  const profile = await profiles.get(ownerId)
  if (profile?.status !== 'active') throw Error('Bot 已停用或不存在')
  const project = await realpath(await profiles.deskPath(ownerId))
  const a = session ? await affairs.read(z.string().uuid().parse(session.affairId)) : undefined
  if (a && (a.ownerId !== ownerId || !a.directory || a.directory.error))
    throw Error('交办的负责 Bot 或目录已变化')
  if (
    a &&
    !memoryOnly &&
    (!a.confirmed ||
      a.paused ||
      a.research?.phase === 'done' ||
      !sameHome(profile.workspaceHome, a.workspaceHome))
  )
    throw Error('执行会话的负责 Bot 或已确认约定已变化')
  const cwd = a?.directory?.path ?? project
  if (
    !memoryOnly &&
    (context.trustedWorkspace?.kind !== 'local' ||
      (await realpath(context.trustedWorkspace.rootPath)) !== cwd)
  )
    throw Error('当前运行未绑定到负责 Bot 的项目或交办目录')
  const protectedPaths = [
    await realpath(userData),
    join(await realpath(await personal()), 'Owner'),
    ...(await affairs.registeredFolders(a?.id)),
  ]
  if (a?.directory)
    protectedPaths.push(
      ...['.owner.json', '事务配置.md', '调度.md', ...a.directory.files].map((name) =>
        join(cwd, name),
      ),
    )
  const writable = memoryOnly
    ? []
    : [cwd, ...(await resolveWritableSubdirs(project, a?.writableSubdirs ?? []))]
  const desk = context.ownerDeskFiles
  if (desk && process.platform === 'darwin' && context.runOwnerCommand) {
    // A reassignment changes a desk read grant without changing the registered folder list.
    const latest = await canonicalDeskFiles(
      project,
      await personal(),
      userData,
      await affairs.deskFolders(ownerId),
    )
    if (
      desk.readRoots.some((p) => !latest.readRoots.includes(p)) ||
      latest.deniedRoots.some((p) => !desk.deniedRoots.includes(p))
    )
      throw Error('Bot 名下的交办目录已变化，请开始新一轮运行')
  }
  const verified = context.ownerVerifiedCommandScope
  return {
    ownerId,
    level: profile.level,
    confirmAfterExternalRead: profile.confirmAfterExternalRead,
    project,
    cwd,
    affairId: a?.id,
    deskFiles: context.ownerDeskFiles,
    memoryOnly,
    commandNeedsConfirmation: context.ownerCommandNeedsConfirmation,
    scriptSandboxVerified:
      !!verified &&
      protectedPaths.every((root) => verified.protected.includes(root)) &&
      verified.writable.every((root) => writable.includes(root)),
    writable,
    protected: protectedPaths,
    externalEvidence: !!(
      a?.research?.docs.length ||
      a?.research?.web?.searches.length ||
      a?.research?.files?.length
    ),
  }
}
