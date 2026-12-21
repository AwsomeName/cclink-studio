import { hostname, platform, release } from 'node:os'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CclinkIdentity } from '../../shared/cclink'
import type { AuthSession, CclinkUserProfile } from '../../shared/ipc/auth'
import { callCclinkCloud, decodeUserSigUserId, isTerminalAuthError } from './cloud-function-client'
import { CclinkSessionStore } from './session-store'

interface DesktopAuthData {
  session?: {
    accessToken?: string
    refreshToken?: string
    expiresIn?: number
    expiresAt?: string | null
  }
  user?: Record<string, unknown>
  im?: { sdkAppId?: number; userId?: string; userSig?: string }
}

interface DeviceIdentity {
  id: string
  name: string
}

const authTimeout = () => AbortSignal.timeout(15000)

export class CclinkAuthService {
  private readonly sessionStore: CclinkSessionStore
  private readonly userFilePath: string
  private readonly deviceFilePath: string
  private refreshToken: string | null = null
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0
  private user: CclinkUserProfile | null = null
  private identity: CclinkIdentity | null = null
  private inFlightRefresh: Promise<void> | null = null
  private accountOnly = false
  private generation = 0

  constructor(
    private readonly baseUrl: string | null,
    private readonly userDataPath: string,
  ) {
    this.sessionStore = new CclinkSessionStore(userDataPath)
    this.userFilePath = join(userDataPath, 'cclink-user.json')
    this.deviceFilePath = join(userDataPath, 'cclink-device.json')
  }

  initialize(): void {
    const saved = this.sessionStore.load()
    this.refreshToken = saved?.refreshToken ?? null
    this.accountOnly = Boolean(saved?.accountOnly)
    this.removePersistedUserProfile()
    this.user = null
    this.accessToken = null
    this.accessTokenExpiresAt = 0
    this.identity = null
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl)
  }
  getUser(): CclinkUserProfile | null {
    return this.user
  }
  getIdentity(): CclinkIdentity | null {
    return this.identity
  }

  async sendSmsCode(phone: string): Promise<{ success: boolean; error?: string }> {
    try {
      await callCclinkCloud(this.baseUrl, 'desktopSendSmsCode', { phone }, authTimeout())
      return { success: true }
    } catch (error) {
      return { success: false, error: describeError(error) }
    }
  }

  async login(phone: string, code: string, mode?: 'account'): Promise<CclinkUserProfile> {
    const generation = ++this.generation
    const device = mode === 'account' ? null : this.getOrCreateDevice()
    const data = await callCclinkCloud<DesktopAuthData>(
      this.baseUrl,
      'desktopLoginByPhone',
      {
        phone,
        code,
        ...(device && { device_id: device.id, device_name: device.name }),
        platform: 'desktop',
      },
      authTimeout(),
    )
    if (this.generation !== generation) throw new Error('登录状态已变化')
    this.acceptDesktopAuth(data, device, !device, phone)
    return this.user!
  }

  currentSession(): AuthSession {
    return {
      loggedIn: Boolean(this.user),
      user: this.user,
      ...(this.accountOnly && { accountOnly: true }),
    }
  }

  async restoreSession(): Promise<AuthSession> {
    if (!this.refreshToken || (this.user && Date.now() < this.accessTokenExpiresAt))
      return this.currentSession()
    const generation = this.generation
    try {
      // Showing an account in the title bar must never register a device, even for legacy sessions.
      await this.refreshDesktopAuth(false)
      return this.currentSession()
    } catch (error) {
      if (generation !== this.generation) return this.currentSession()
      if (isTerminalAuthError(error)) {
        this.logout()
        return { loggedIn: false, user: null }
      }
      return { loggedIn: false, user: null, offline: true }
    }
  }

  async registerRemoteDevice(): Promise<void> {
    if (!this.accountOnly) return
    const generation = this.generation
    try {
      await this.refreshDesktopAuth(true)
    } catch (error) {
      if (generation === this.generation && isTerminalAuthError(error)) this.logout()
      throw error
    }
  }

  async ensureIdentity(): Promise<CclinkIdentity> {
    if (this.accountOnly) throw new Error('请先在「设置 → CCLink」连接 CCLink 远程服务')
    if (this.identity && this.accessToken && Date.now() < this.accessTokenExpiresAt)
      return this.identity
    await this.refreshDesktopAuth(true)
    if (!this.identity) throw new Error('CCLink 云服务未返回远程身份')
    return this.identity
  }

  logout(): void {
    this.sessionStore.clear()
    this.generation++
    this.inFlightRefresh = null
    this.accountOnly = false
    this.refreshToken = null
    this.accessToken = null
    this.accessTokenExpiresAt = 0
    this.identity = null
    this.user = null
    try {
      if (existsSync(this.userFilePath)) unlinkSync(this.userFilePath)
    } catch {
      // 本地 token 已清除；资料文件清理失败不恢复登录态。
    }
  }

  private async refreshDesktopAuth(registerDevice: boolean): Promise<void> {
    const generation = this.generation
    while (this.inFlightRefresh) {
      await this.inFlightRefresh
      if (generation !== this.generation) throw new Error('登录状态已变化')
      if (!registerDevice || this.identity) return
    }
    const refreshToken = this.refreshToken
    if (!refreshToken) throw new Error('请先登录 CCLink')
    const device = registerDevice ? this.getOrCreateDevice() : null
    const request = callCclinkCloud<DesktopAuthData>(
      this.baseUrl,
      'desktopRefresh',
      {
        refreshToken,
        ...(device && {
          device_id: device.id,
          device_name: device.name,
          os: `${platform()} ${release()}`,
        }),
        platform: 'desktop',
      },
      authTimeout(),
    ).then((data) => {
      if (this.generation !== generation) throw new Error('登录状态已变化')
      this.acceptDesktopAuth(data, device, !device && this.accountOnly)
    })
    this.inFlightRefresh = request
    try {
      await request
    } finally {
      if (this.inFlightRefresh === request) this.inFlightRefresh = null
    }
  }

  private acceptDesktopAuth(
    data: DesktopAuthData,
    device: DeviceIdentity | null,
    accountOnly: boolean,
    fallbackPhone?: string,
  ): void {
    const accessToken = text(data.session?.accessToken)
    const refreshToken = text(data.session?.refreshToken)
    const expiresIn = Number(data.session?.expiresIn ?? expiresInFrom(data.session?.expiresAt))
    if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new Error('CCLink 云服务未返回完整 Session')
    }
    const user = normalizeUser(data.user, fallbackPhone)
    const imUserId = text(data.user?.imUserId ?? data.user?.im_user_id)
    if (
      !user.id ||
      (imUserId && imUserId !== user.id) ||
      (!fallbackPhone && this.user && this.user.id !== user.id)
    )
      throw new Error('CCLink 云服务未返回一致的账号身份')
    const identity = device ? this.remoteIdentity(data, device, user, accessToken) : null
    const expiresAt = Date.now() + expiresIn * 1000
    this.sessionStore.save(refreshToken, expiresAt, accountOnly)
    this.user = user
    this.refreshToken = refreshToken
    this.accessToken = accessToken
    this.accessTokenExpiresAt = expiresAt
    this.identity = identity
    this.accountOnly = accountOnly
  }

  private remoteIdentity(
    data: DesktopAuthData,
    device: DeviceIdentity,
    user: CclinkUserProfile,
    accessToken: string,
  ): CclinkIdentity {
    const imUserId = text(data.user?.imUserId ?? data.user?.im_user_id)
    const clientImUserId = text(
      data.im?.userId ?? data.user?.clientImUserId ?? data.user?.client_im_user_id,
    )
    const imUserSig = text(data.im?.userSig)
    const sdkAppId = Number(data.im?.sdkAppId ?? data.user?.sdkAppId ?? data.user?.sdk_app_id ?? 0)
    if (
      !user.id ||
      !imUserId ||
      !clientImUserId ||
      !imUserSig ||
      !sdkAppId ||
      user.id !== imUserId
    ) {
      throw new Error('CCLink 云服务未返回一致的设备 IM 身份')
    }
    const signedUserId = decodeUserSigUserId(imUserSig)
    if (signedUserId && signedUserId !== clientImUserId)
      throw new Error('CCLink UserSig 身份不匹配')
    return {
      accountUserId: user.id,
      imUserId,
      clientImUserId,
      imUserSig,
      authToken: accessToken,
      sdkAppId,
      deviceId: device.id,
      deviceName: device.name,
      expiresAt: data.session?.expiresAt,
      updatedAt: Date.now(),
    }
  }

  private removePersistedUserProfile(): void {
    if (!existsSync(this.userFilePath)) return
    try {
      unlinkSync(this.userFilePath)
    } catch {
      // 删除失败也不读取、不迁移，更不能据此恢复登录结论。
    }
  }

  private getOrCreateDevice(): DeviceIdentity {
    const existing = readJsonFile<DeviceIdentity>(this.deviceFilePath)
    if (existing?.id && existing.name) return existing
    const device = { id: `studio-${randomUUID()}`, name: hostname() || 'CCLink Studio' }
    mkdirSync(this.userDataPath, { recursive: true })
    writeFileSync(this.deviceFilePath, `${JSON.stringify(device, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    ensurePrivate(this.deviceFilePath)
    return device
  }
}

function normalizeUser(
  source: Record<string, unknown> | undefined,
  fallbackPhone: string | undefined,
): CclinkUserProfile {
  const src = source ?? {}
  const phone = text(src.phone ?? src.mobile ?? fallbackPhone) || null
  return {
    id: text(src.id ?? src.userId ?? src.user_id),
    nickname: text(src.nickname ?? src.name),
    avatarUrl: text(src.avatarUrl ?? src.avatar_url),
    phone,
    loginMethod: 'phone',
    lastLoginAt: Date.now(),
  }
}

function readJsonFile<T>(path: string): T | null {
  try {
    if (!existsSync(path)) return null
    const value = JSON.parse(readFileSync(path, 'utf8')) as T
    ensurePrivate(path)
    return value
  } catch {
    return null
  }
}

function ensurePrivate(path: string): void {
  try {
    chmodSync(path, 0o600)
  } catch (error) {
    if (process.platform !== 'win32') throw error
  }
}

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}
function expiresInFrom(value?: string | null): number {
  const time = value ? new Date(value).getTime() : NaN
  return Number.isFinite(time) ? Math.max(1, Math.floor((time - Date.now()) / 1000)) : 86400 * 90
}
function describeError(error: unknown): string {
  if (error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError'))
    return '连接 CCLink 失败，请检查网络后重试'
  return error instanceof Error ? error.message : 'CCLink 服务请求失败'
}
