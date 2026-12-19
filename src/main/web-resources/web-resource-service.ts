import { browserSiteKey } from '../../shared/web-resources/browser-site-key'
import { createHash, randomUUID } from 'node:crypto'
import type {
  ClaimLegacyWebConnectionsSummary,
  BeginWebResourceDraftResult,
  SiteLoginRequest,
  SiteLoginBinding,
  CancelWebResourceDraftResult,
  CreateWebConnectionInput,
  SaveWebResourceDraftInput,
  UpdateWebAccountInput,
  WebAccount,
  WebAccountGroup,
  WebResourceConnection,
  WebResourceOperationResult,
  WebResourceLaunchDescriptor,
  WebResourceSnapshot,
} from '../../shared/web-resources/web-resource-types'
import {
  createWebAccountGroupInputSchema,
  mergeWebAccountsInputSchema,
  parseCreateWebConnectionInput,
  updateWebAccountGroupInputSchema,
  updateWebAccountInputSchema,
} from '../../shared/web-resources/web-resource-schema'
import { WebResourceStore } from './web-resource-store'
import { WebResourceDraftStore, type WebResourceDraftRecord } from './web-resource-draft-store'
import {
  classifyWebServiceStartupError,
  WebServiceStartupError,
} from '../diagnostics/web-service-startup-error'

const WEBSITE_LIMIT = 1_000
const PRINCIPAL_LIMIT = 500
const ACCOUNT_LIMIT = 2_000

function normalizedKey(value: string): string {
  return value.trim().toLocaleLowerCase()
}

function fromDraft(account: WebAccount, id: string): boolean {
  return account.sourceDraftId
    ? account.sourceDraftId === id
    : account.browserProfileId === 'web-draft-' + id
}

function publicError(error: unknown): WebResourceOperationResult<never> {
  const message = error instanceof Error ? error.message : String(error)
  return {
    success: false,
    error: {
      code: message.includes('限制') ? 'RESOURCE_LIMIT_REACHED' : 'STORAGE_UNAVAILABLE',
      message: message.includes('限制') ? message : '网站与账号数据保存失败',
    },
  }
}

function siteScope(workspaceId: string, origin: string): string | undefined {
  const site = browserSiteKey(origin)
  return site
    ? createHash('sha256')
        .update(JSON.stringify([workspaceId, site]))
        .digest('hex')
    : undefined
}

export class WebResourceService {
  private snapshot: WebResourceSnapshot | null = null
  private drafts: WebResourceDraftRecord[] = []
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly store = new WebResourceStore(),
    private readonly draftStore = new WebResourceDraftStore(),
  ) {}

  async load(): Promise<void> {
    try {
      ;[this.snapshot, this.drafts] = await Promise.all([this.store.load(), this.draftStore.load()])
    } catch (error) {
      throw classifyWebServiceStartupError(error, 'read-state')
    }
    try {
      this.assertReferentialIntegrity(this.snapshot)
      // The account file is committed first. An interrupted index write must never
      // give cleanup ownership of a registered profile, including archived accounts.
      this.drafts = this.drafts
        .filter((draft) => !this.resolveAccountIdByProfile(draft.browserProfileId))
        .map((draft) => (draft.state === 'saving' ? { ...draft, state: 'open' } : draft))
    } catch (error) {
      throw new WebServiceStartupError(
        'validate-state',
        'STATE_INVALID',
        '网站账号状态引用校验失败',
        error,
      )
    }
  }

  /** Resolve and reserve in one mutation so simultaneous first tabs cannot fork the login. */
  async resolveSiteLogin(
    workspaceId: string,
    input: SiteLoginRequest,
  ): Promise<WebResourceOperationResult<SiteLoginBinding>> {
    return this.mutate<SiteLoginBinding>(async () => {
      const snapshot = this.snapshot
      if (!snapshot) return this.unavailable()
      if ('restoreDraftId' in input) {
        const id = input.restoreDraftId
        const account = snapshot.accounts.find((a) => fromDraft(a, id))
        if (account && !account.archivedAt && !account.mergedIntoAccountId) {
          return {
            success: true,
            data: {
              kind: 'account',
              accountId: account.id,
              browserProfileId: account.browserProfileId,
            },
          }
        }
        const draft = this.drafts.find(
          (d) => d.id === id && d.workspaceId === workspaceId && d.state === 'open',
        )
        if (!draft || account) return this.draftNotFound()
        return {
          success: true,
          data: { kind: 'draft', draftId: id, browserProfileId: draft.browserProfileId },
        }
      }
      const key = siteScope(workspaceId, input.origin)
      if (!key) return { success: false, error: { code: 'INVALID_INPUT', message: '网站地址无效' } }
      const blank = input.blankDraftId
        ? this.drafts.find(
            (d) =>
              d.id === input.blankDraftId && d.workspaceId === workspaceId && d.state === 'open',
          )
        : undefined
      if (input.blankDraftId && !blank) return this.draftNotFound()
      const useDraft = (
        draft: WebResourceDraftRecord,
      ): WebResourceOperationResult<SiteLoginBinding> => ({
        success: true,
        data: { kind: 'draft', draftId: draft.id, browserProfileId: draft.browserProfileId },
      })
      // An explicit “add account” blank must not acquire the ordinary login on first navigation.
      if (blank?.isolated) return useDraft(blank)
      const savedId = snapshot.browserDefaults?.[key]
      const draft = this.drafts.find(
        (d) => d.workspaceId === workspaceId && d.siteScope === key && d.state === 'open',
      )
      const site = browserSiteKey(input.origin)
      const origins = new Map(
        snapshot.websites
          .filter((w) => browserSiteKey(w.origin) === site)
          .map((w) => [w.id, w.origin]),
      )
      const accounts = snapshot.accounts.filter(
        (a) => !a.archivedAt && !a.mergedIntoAccountId && origins.has(a.websiteId),
      )
      const selected = accounts.find((a) => a.id === input.selectedAccountId)
      if (input.selectedAccountId && !selected) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '该账号已失效，请重新打开网站' },
        }
      }
      // Two first-open dialogs can resolve in either order. Honor the clicked
      // account for this tab without replacing another tab's committed default.
      const current = accounts.find((a) => a.id === savedId)
      // An archived preference must not displace the new shared draft when
      // another account is added later.
      if (draft && !current && !selected) return useDraft(draft)
      const account =
        selected ?? current ?? (!savedId && accounts.length === 1 ? accounts[0] : undefined)
      if (account) {
        if (!current && !draft) {
          const next = {
            ...snapshot,
            revision: snapshot.revision + 1,
            browserDefaults: { ...snapshot.browserDefaults, [key]: account.id },
          }
          await this.store.save(next)
          this.snapshot = next
        }
        return {
          success: true,
          data: {
            kind: 'account',
            accountId: account.id,
            browserProfileId: account.browserProfileId,
          },
        }
      }
      if (accounts.length) {
        return {
          success: true,
          data: {
            kind: 'choose',
            accounts: accounts.map((a) => ({
              id: a.id,
              label: a.label,
              origin: origins.get(a.websiteId)!,
            })),
          },
        }
      }
      if (blank && !blank.siteScope) {
        const next = this.drafts.map((d) => (d.id === blank.id ? { ...d, siteScope: key } : d))
        await this.draftStore.save(next)
        this.drafts = next
        return useDraft(blank)
      }
      const created = await this.createDraftNow(workspaceId, undefined, false, key)
      return created.success ? { success: true, data: { kind: 'draft', ...created.data } } : created
    })
  }

  async beginDraft(
    workspaceId: string,
    existingBrowserProfileId?: string | null,
    isolated = false,
  ): Promise<WebResourceOperationResult<BeginWebResourceDraftResult>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      if (existingBrowserProfileId) {
        const saved = this.getConnectionByProfile(existingBrowserProfileId)
        if (saved || this.resolveAccountIdByProfile(existingBrowserProfileId)) {
          return {
            success: false,
            error: {
              code: 'DUPLICATE_ACCOUNT',
              message: '当前登录环境已经保存为全局账号',
              ...(saved ? { context: { existingAccountId: saved.account.id } } : {}),
            },
          }
        }
        const existingDraft = this.drafts.find(
          (item) => item.browserProfileId === existingBrowserProfileId,
        )
        if (existingDraft) {
          if (existingDraft.workspaceId !== workspaceId) {
            return {
              success: false,
              error: {
                code: 'DRAFT_MISMATCH',
                message: '当前登录环境正在另一个项目中保存',
              },
            }
          }
          return {
            success: true,
            data: {
              draftId: existingDraft.id,
              browserProfileId: existingDraft.browserProfileId,
            },
          }
        }
      }
      return this.createDraftNow(workspaceId, existingBrowserProfileId, isolated)
    })
  }

  private async createDraftNow(
    workspaceId: string,
    existingBrowserProfileId?: string | null,
    isolated = false,
    siteScope?: string,
  ): Promise<WebResourceOperationResult<BeginWebResourceDraftResult>> {
    if (this.drafts.length >= 200) {
      return {
        success: false,
        error: { code: 'RESOURCE_LIMIT_REACHED', message: '未完成的网站账号草稿过多' },
      }
    }
    const id = randomUUID()
    const now = new Date().toISOString()
    const record: WebResourceDraftRecord = {
      id,
      workspaceId,
      ...(isolated ? { isolated } : {}),
      ...(siteScope ? { siteScope } : {}),
      browserProfileId: existingBrowserProfileId ?? `web-draft-${id}`,
      state: 'open',
      createdAt: now,
      updatedAt: now,
    }
    await this.draftStore.save([...this.drafts, record])
    this.drafts = [...this.drafts, record]
    return { success: true, data: { draftId: id, browserProfileId: record.browserProfileId } }
  }

  async saveDraft(
    workspaceId: string,
    input: SaveWebResourceDraftInput,
    browserState: { url: string | null; title: string | null; profileId: string | null },
  ): Promise<WebResourceOperationResult<WebResourceConnection>> {
    return this.mutateConnection(async () => {
      if (!this.snapshot) return this.unavailable()
      const draft = this.drafts.find(
        (item) => item.id === input.draftId && item.workspaceId === workspaceId,
      )
      if (!draft) {
        const converted = browserState.profileId
          ? this.getConnectionByProfile(browserState.profileId)
          : undefined
        return converted && fromDraft(converted.account, input.draftId)
          ? { success: true, data: converted }
          : this.draftNotFound()
      }
      if (browserState.profileId !== draft.browserProfileId) {
        return {
          success: false,
          error: { code: 'DRAFT_MISMATCH', message: '当前标签页不属于这个网站账号草稿' },
        }
      }
      const existing = this.getConnectionByProfile(draft.browserProfileId)
      if (existing) {
        await this.removeDraftBestEffort(draft.id)
        return { success: true, data: existing }
      }
      let url: URL
      try {
        url = new URL(browserState.url ?? '')
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('unsupported')
      } catch {
        return {
          success: false,
          error: {
            code: 'INVALID_BROWSER_STATE',
            message: '请先在当前标签页打开要保存的网站',
          },
        }
      }
      if (draft.state === 'cleanup-pending') return this.draftNotFound()
      if (draft.siteScope && draft.siteScope !== siteScope(workspaceId, url.origin)) {
        return {
          success: false,
          error: {
            code: 'DRAFT_MISMATCH',
            message:
              '此标签与原网站共享登录。请在新标签中直接打开当前网站后再保存账号。原登录和页面已保留。',
          },
        }
      }
      const displayName = input.displayName.trim()
      if (!displayName || displayName.length > 160) {
        return {
          success: false,
          error: { code: 'INVALID_INPUT', message: '请输入 1–160 个字符的账号名称' },
        }
      }
      const savingDraft = {
        ...draft,
        state: 'saving' as const,
        updatedAt: new Date().toISOString(),
      }
      const nextDrafts = this.drafts.map((item) => (item.id === draft.id ? savingDraft : item))
      await this.draftStore.save(nextDrafts)
      this.drafts = nextDrafts

      const websiteName = browserState.title?.trim().slice(0, 120) || url.hostname
      const created = await this.createConnectionNow(
        {
          workspaceRef:
            input.workspaceRef.kind === 'remote' ? { kind: 'global' } : input.workspaceRef,
          websiteName,
          entryUrl: url.toString(),
          principalKind: 'organization',
          principalName: displayName,
          accountLabel: displayName,
        },
        draft.browserProfileId,
        true,
        input.duplicateResolution === 'save-another',
        draft,
      ).catch(publicError)
      if (!created.success) {
        const reopened = {
          ...savingDraft,
          state: 'open' as const,
          updatedAt: new Date().toISOString(),
        }
        const reopenedDrafts = this.drafts.map((item) => (item.id === draft.id ? reopened : item))
        // Keep the live binding even if the disk is still unavailable. A persisted
        // "saving" record without an account is also reopened on startup.
        this.drafts = reopenedDrafts
        await this.draftStore.save(reopenedDrafts)
        return created
      }
      return created
    })
  }

  async cancelDraft(
    workspaceId: string,
    draftId: string,
    browserProfileId: string | null,
    cleanupProfile: (profileId: string) => Promise<void>,
  ): Promise<WebResourceOperationResult<CancelWebResourceDraftResult>> {
    return this.mutate(async () => {
      const draft = this.drafts.find(
        (item) => item.id === draftId && item.workspaceId === workspaceId,
      )
      if (!draft) return this.draftNotFound()
      if (this.resolveAccountIdByProfile(draft.browserProfileId)) {
        await this.removeDraftBestEffort(draft.id)
        return this.draftNotFound()
      }
      if (browserProfileId && browserProfileId !== draft.browserProfileId) {
        return {
          success: false,
          error: { code: 'DRAFT_MISMATCH', message: '当前标签页不属于这个网站账号草稿' },
        }
      }
      const pending = {
        ...draft,
        state: 'cleanup-pending' as const,
        updatedAt: new Date().toISOString(),
      }
      const nextDrafts = this.drafts.map((item) => (item.id === draft.id ? pending : item))
      await this.draftStore.save(nextDrafts)
      this.drafts = nextDrafts
      try {
        await cleanupProfile(draft.browserProfileId)
        const remaining = this.drafts.filter((item) => item.id !== draft.id)
        await this.draftStore.save(remaining)
        this.drafts = remaining
        return { success: true, data: { draftId, cleaned: true } }
      } catch (error) {
        console.error('[WebResourceService] 网站账号草稿清理失败:', error)
        return {
          success: false,
          error: { code: 'CLEANUP_FAILED', message: '草稿登录环境清理失败，请重试关闭' },
        }
      }
    })
  }

  async reconcileDrafts(cleanupProfile: (profileId: string) => Promise<void>): Promise<void> {
    await this.mutate(async () => {
      const remaining: WebResourceDraftRecord[] = []
      for (const draft of this.drafts) {
        if (this.resolveAccountIdByProfile(draft.browserProfileId)) continue
        // 普通网页也使用草稿 Profile。重启不能把仍可恢复的网页登录环境当作垃圾清理。
        // saving 且尚无账号记录表示保存被中断，恢复为可重试草稿。
        if (draft.state !== 'cleanup-pending') {
          remaining.push({ ...draft, state: 'open' })
          continue
        }
        try {
          await cleanupProfile(draft.browserProfileId)
        } catch (error) {
          console.error('[WebResourceService] 遗留网站账号草稿清理失败:', error)
          remaining.push({
            ...draft,
            state: 'cleanup-pending',
            updatedAt: new Date().toISOString(),
          })
        }
      }
      await this.draftStore.save(remaining)
      this.drafts = remaining
      return { success: true, data: undefined }
    })
  }

  resolveLaunch(accountId: string): WebResourceOperationResult<WebResourceLaunchDescriptor> {
    const connection = this.getConnection(accountId)
    if (!connection) {
      return {
        success: false,
        error: { code: 'RESOURCE_NOT_FOUND', message: '网站账号不存在或已归档' },
      }
    }
    return {
      success: true,
      data: {
        webResourceRef: {
          accountId: connection.account.id,
        },
        title: connection.website.name,
        entryUrl: connection.website.entryUrl,
        browserProfileId: connection.account.browserProfileId,
      },
    }
  }

  /** 仅供主进程执行边界识别登记账号 Tab；不得把 Profile 反查能力暴露给模型。 */
  resolveAccountIdByProfile(browserProfileId: string | null | undefined): string | null {
    if (!browserProfileId) return null
    return (
      this.snapshot?.accounts.find((account) => account.browserProfileId === browserProfileId)
        ?.id ?? null
    )
  }

  getSnapshot(): WebResourceOperationResult<WebResourceSnapshot> {
    if (!this.snapshot) {
      return {
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: '网站与账号服务尚未就绪' },
      }
    }
    return { success: true, data: structuredClone(this.snapshot) }
  }

  async createConnection(
    rawInput: CreateWebConnectionInput,
    _projectId: string,
    browserProfileId = `web-${randomUUID()}`,
  ): Promise<WebResourceOperationResult<WebResourceConnection>> {
    let resolveResult:
      | ((result: WebResourceOperationResult<WebResourceConnection>) => void)
      | undefined
    const result = new Promise<WebResourceOperationResult<WebResourceConnection>>((resolve) => {
      resolveResult = resolve
    })

    const mutate = async (): Promise<void> => {
      try {
        resolveResult?.(await this.createConnectionNow(rawInput, browserProfileId))
      } catch (error) {
        resolveResult?.(publicError(error))
      }
    }
    this.mutationQueue = this.mutationQueue.then(mutate, mutate)
    await this.mutationQueue
    return result
  }

  async flush(): Promise<void> {
    await this.mutationQueue
    await Promise.all([this.store.flush(), this.draftStore.flush()])
  }

  async confirmLogin(
    accountId: string,
  ): Promise<WebResourceOperationResult<WebResourceConnection>> {
    return this.mutateConnection(async () => {
      if (!this.snapshot) return this.unavailable()
      const account = this.snapshot.accounts.find(
        (item) => item.id === accountId && !item.archivedAt,
      )
      if (!account) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '网站账号不存在或已归档' },
        }
      }
      const website = this.snapshot.websites.find((item) => item.id === account.websiteId)
      const principal = this.snapshot.principals.find((item) => item.id === account.principalId)
      if (!website || !principal) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '网站账号引用已经失效' },
        }
      }
      const now = new Date().toISOString()
      const confirmed = { ...account, loginConfirmedAt: now, updatedAt: now }
      const next = {
        ...this.snapshot,
        revision: this.snapshot.revision + 1,
        accounts: this.snapshot.accounts.map((item) => (item.id === account.id ? confirmed : item)),
      }
      await this.store.save(next)
      this.snapshot = next
      return {
        success: true,
        data: {
          website: structuredClone(website),
          principal: structuredClone(principal),
          account: structuredClone(confirmed),
        },
      }
    })
  }

  async updateAccount(
    rawInput: UpdateWebAccountInput,
  ): Promise<WebResourceOperationResult<WebAccount>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      const parsed = updateWebAccountInputSchema.safeParse(rawInput)
      if (!parsed.success) {
        return {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: '请输入 1–160 个字符的账号手机号或平台用户名',
          },
        }
      }
      const current = this.snapshot.accounts.find(
        (item) => item.id === parsed.data.accountId && !item.archivedAt,
      )
      if (!current) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '网站账号不存在或已归档' },
        }
      }
      const duplicate = this.snapshot.accounts.find(
        (item) =>
          item.id !== current.id &&
          !item.archivedAt &&
          item.websiteId === current.websiteId &&
          item.principalId === current.principalId &&
          normalizedKey(item.label) === normalizedKey(parsed.data.label),
      )
      if (duplicate) {
        return {
          success: false,
          error: {
            code: 'DUPLICATE_ACCOUNT',
            message: '该网站已存在同名账号',
            context: { existingAccountId: duplicate.id },
          },
        }
      }
      const updated: WebAccount = {
        ...current,
        label: parsed.data.label,
        updatedAt: new Date().toISOString(),
      }
      const next: WebResourceSnapshot = {
        ...this.snapshot,
        revision: this.snapshot.revision + 1,
        accounts: this.snapshot.accounts.map((item) => (item.id === updated.id ? updated : item)),
      }
      await this.store.save(next)
      this.snapshot = next
      return { success: true, data: structuredClone(updated) }
    })
  }

  async claimLegacyConnections(
    _projectId: string,
  ): Promise<WebResourceOperationResult<ClaimLegacyWebConnectionsSummary>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      return { success: true, data: { claimedCount: 0 } }
    })
  }

  async createAccountGroup(
    rawInput: unknown,
  ): Promise<WebResourceOperationResult<WebAccountGroup>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      const parsed = createWebAccountGroupInputSchema.safeParse(rawInput)
      if (!parsed.success) {
        return { success: false, error: { code: 'INVALID_INPUT', message: '运营矩阵参数无效' } }
      }
      const validation = this.validateActiveAccounts(parsed.data.accountIds)
      if (!validation.success) return validation
      const now = new Date().toISOString()
      const group: WebAccountGroup = {
        id: randomUUID(),
        name: parsed.data.name,
        revision: 1,
        accountIds: parsed.data.accountIds,
        createdAt: now,
        updatedAt: now,
      }
      const next = {
        ...this.snapshot,
        revision: this.snapshot.revision + 1,
        accountGroups: [...this.snapshot.accountGroups, group],
      }
      await this.store.save(next)
      this.snapshot = next
      return { success: true, data: structuredClone(group) }
    })
  }

  async updateAccountGroup(
    rawInput: unknown,
  ): Promise<WebResourceOperationResult<WebAccountGroup>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      const parsed = updateWebAccountGroupInputSchema.safeParse(rawInput)
      if (!parsed.success) {
        return { success: false, error: { code: 'INVALID_INPUT', message: '运营矩阵参数无效' } }
      }
      const current = this.snapshot.accountGroups.find(
        (item) => item.id === parsed.data.groupId && !item.archivedAt,
      )
      if (!current) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '运营矩阵不存在或已归档' },
        }
      }
      if (current.revision !== parsed.data.expectedRevision) {
        return {
          success: false,
          error: { code: 'REVISION_CONFLICT', message: '运营矩阵已被其他操作修改，请刷新后重试' },
        }
      }
      const validation = this.validateActiveAccounts(parsed.data.accountIds)
      if (!validation.success) return validation
      const updated: WebAccountGroup = {
        ...current,
        name: parsed.data.name,
        accountIds: parsed.data.accountIds,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      }
      const next = {
        ...this.snapshot,
        revision: this.snapshot.revision + 1,
        accountGroups: this.snapshot.accountGroups.map((item) =>
          item.id === updated.id ? updated : item,
        ),
      }
      await this.store.save(next)
      this.snapshot = next
      return { success: true, data: structuredClone(updated) }
    })
  }

  async archiveAccountGroup(groupId: string): Promise<WebResourceOperationResult<WebAccountGroup>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      const current = this.snapshot.accountGroups.find(
        (item) => item.id === groupId && !item.archivedAt,
      )
      if (!current) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '运营矩阵不存在或已归档' },
        }
      }
      const now = new Date().toISOString()
      const archived = { ...current, archivedAt: now, updatedAt: now }
      const next = {
        ...this.snapshot,
        revision: this.snapshot.revision + 1,
        accountGroups: this.snapshot.accountGroups.map((item) =>
          item.id === archived.id ? archived : item,
        ),
      }
      await this.store.save(next)
      this.snapshot = next
      return { success: true, data: structuredClone(archived) }
    })
  }

  async archiveAccount(accountId: string): Promise<WebResourceOperationResult<WebAccount>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      const current = this.snapshot.accounts.find(
        (item) => item.id === accountId && !item.archivedAt,
      )
      if (!current) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '网站账号不存在或已归档' },
        }
      }
      const now = new Date().toISOString()
      const archived = { ...current, archivedAt: now, updatedAt: now }
      const accountGroups = this.snapshot.accountGroups.map((group) => {
        if (group.archivedAt || !group.accountIds.includes(accountId)) return group
        const accountIds = group.accountIds.filter((id) => id !== accountId)
        return {
          ...group,
          revision: group.revision + 1,
          accountIds: accountIds.length > 0 ? accountIds : group.accountIds,
          archivedAt: accountIds.length > 0 ? undefined : now,
          updatedAt: now,
        }
      })
      const next = {
        ...this.snapshot,
        revision: this.snapshot.revision + 1,
        accounts: this.snapshot.accounts.map((item) => (item.id === archived.id ? archived : item)),
        accountGroups,
      }
      await this.store.save(next)
      this.snapshot = next
      return { success: true, data: structuredClone(archived) }
    })
  }

  async mergeAccounts(rawInput: unknown): Promise<WebResourceOperationResult<WebAccount>> {
    return this.mutate(async () => {
      if (!this.snapshot) return this.unavailable()
      const parsed = mergeWebAccountsInputSchema.safeParse(rawInput)
      if (!parsed.success || parsed.data.primaryAccountId === parsed.data.duplicateAccountId) {
        return { success: false, error: { code: 'INVALID_INPUT', message: '合并账号参数无效' } }
      }
      const primary = this.snapshot.accounts.find(
        (item) => item.id === parsed.data.primaryAccountId && !item.archivedAt,
      )
      const duplicate = this.snapshot.accounts.find(
        (item) => item.id === parsed.data.duplicateAccountId && !item.archivedAt,
      )
      if (!primary || !duplicate) {
        return {
          success: false,
          error: { code: 'RESOURCE_NOT_FOUND', message: '待合并账号不存在或已归档' },
        }
      }
      if (
        primary.websiteId !== duplicate.websiteId ||
        primary.principalId !== duplicate.principalId
      ) {
        return {
          success: false,
          error: { code: 'INVALID_INPUT', message: '只能合并同一网站、同一业务主体的重复账号' },
        }
      }
      const now = new Date().toISOString()
      const merged: WebAccount = {
        ...duplicate,
        mergedIntoAccountId: primary.id,
        archivedAt: now,
        updatedAt: now,
      }
      const accountGroups = this.snapshot.accountGroups.map((group) => {
        if (!group.accountIds.includes(duplicate.id)) return group
        return {
          ...group,
          revision: group.revision + 1,
          accountIds: [
            ...new Set(group.accountIds.map((id) => (id === duplicate.id ? primary.id : id))),
          ],
          updatedAt: now,
        }
      })
      const next = {
        ...this.snapshot,
        revision: this.snapshot.revision + 1,
        accounts: this.snapshot.accounts.map((item) => (item.id === merged.id ? merged : item)),
        accountGroups,
      }
      await this.store.save(next)
      this.snapshot = next
      return { success: true, data: structuredClone(merged) }
    })
  }

  private async createConnectionNow(
    rawInput: CreateWebConnectionInput,
    browserProfileId: string,
    loginConfirmed = false,
    allowDuplicateLabel = false,
    sourceDraft?: WebResourceDraftRecord,
  ): Promise<WebResourceOperationResult<WebResourceConnection>> {
    if (!this.snapshot) {
      return {
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: '网站与账号服务尚未就绪' },
      }
    }

    let input: CreateWebConnectionInput
    try {
      input = parseCreateWebConnectionInput(rawInput)
    } catch {
      return {
        success: false,
        error: { code: 'INVALID_INPUT', message: '网站或账号参数无效' },
      }
    }

    const url = new URL(input.entryUrl)
    url.hash = ''
    const entryUrl = url.toString()
    const origin = url.origin
    const now = new Date().toISOString()
    const current = this.snapshot

    let website = current.websites.find((item) => item.origin === origin)
    if (!website && current.websites.length >= WEBSITE_LIMIT) {
      return {
        success: false,
        error: { code: 'RESOURCE_LIMIT_REACHED', message: '网站数量已达到限制' },
      }
    }
    website ??= {
      id: randomUUID(),
      name: input.websiteName,
      origin,
      entryUrl,
      notes: input.websiteNotes,
      createdAt: now,
      updatedAt: now,
    }

    let principal = current.principals.find(
      (item) =>
        item.kind === input.principalKind &&
        normalizedKey(item.name) === normalizedKey(input.principalName),
    )
    if (!principal && current.principals.length >= PRINCIPAL_LIMIT) {
      return {
        success: false,
        error: { code: 'RESOURCE_LIMIT_REACHED', message: '主体数量已达到限制' },
      }
    }
    principal ??= {
      id: randomUUID(),
      kind: input.principalKind,
      name: input.principalName,
      createdAt: now,
      updatedAt: now,
    }

    const profileDuplicate = current.accounts.find(
      (item) =>
        !item.archivedAt &&
        item.websiteId === website.id &&
        item.principalId === principal.id &&
        item.browserProfileId === browserProfileId,
    )
    if (profileDuplicate) {
      return {
        success: false,
        error: {
          code: 'DUPLICATE_ACCOUNT',
          message: '该 Browser Profile 已经保存为全局账号',
          context: { existingAccountId: profileDuplicate.id },
        },
      }
    }
    const labelDuplicate = current.accounts.find(
      (item) =>
        !item.archivedAt &&
        item.websiteId === website.id &&
        item.principalId === principal.id &&
        normalizedKey(item.label) === normalizedKey(input.accountLabel),
    )
    if (labelDuplicate && !allowDuplicateLabel) {
      return {
        success: false,
        error: {
          code: 'DUPLICATE_ACCOUNT',
          message: '已存在名称相同的全局网站账号',
          context: { existingAccountId: labelDuplicate.id },
        },
      }
    }
    if (current.accounts.length >= ACCOUNT_LIMIT) {
      return {
        success: false,
        error: { code: 'RESOURCE_LIMIT_REACHED', message: '账号数量已达到限制' },
      }
    }

    // A separate import can also register a profile held by a live draft.
    const registered =
      sourceDraft ?? this.drafts.find((d) => d.browserProfileId === browserProfileId)
    const account: WebAccount = {
      id: randomUUID(),
      websiteId: website.id,
      principalId: principal.id,
      label: input.accountLabel,
      role: input.accountRole,
      browserProfileId,
      loginHint: input.loginHint,
      loginConfirmedAt: loginConfirmed ? now : undefined,
      ...(registered ? { sourceDraftId: registered.id } : {}),
      createdAt: now,
      updatedAt: now,
    }
    const next: WebResourceSnapshot = {
      ...current,
      ...(sourceDraft?.siteScope
        ? { browserDefaults: { ...current.browserDefaults, [sourceDraft.siteScope]: account.id } }
        : {}),
      revision: current.revision + 1,
      websites: current.websites.some((item) => item.id === website.id)
        ? current.websites
        : [...current.websites, website],
      principals: current.principals.some((item) => item.id === principal.id)
        ? current.principals
        : [...current.principals, principal],
      accounts: [...current.accounts, account],
      accountGroups: current.accountGroups,
    }

    await this.store.save(next)
    this.snapshot = next
    if (registered) await this.removeDraftBestEffort(registered.id)
    return {
      success: true,
      data: {
        website: structuredClone(website),
        principal: structuredClone(principal),
        account: structuredClone(account),
      },
    }
  }

  private assertReferentialIntegrity(snapshot: WebResourceSnapshot): void {
    const websiteIds = new Set(snapshot.websites.map((item) => item.id))
    const principalIds = new Set(snapshot.principals.map((item) => item.id))
    for (const account of snapshot.accounts) {
      if (!websiteIds.has(account.websiteId) || !principalIds.has(account.principalId)) {
        throw new Error('网站与账号数据存在失效引用')
      }
      if (
        account.mergedIntoAccountId &&
        !snapshot.accounts.some((item) => item.id === account.mergedIntoAccountId)
      ) {
        throw new Error('网站账号合并引用已失效')
      }
    }
    const accountIds = new Set(snapshot.accounts.map((item) => item.id))
    for (const group of snapshot.accountGroups) {
      if (group.accountIds.some((id) => !accountIds.has(id))) {
        throw new Error('运营矩阵存在失效账号引用')
      }
    }
  }

  private validateActiveAccounts(accountIds: string[]): WebResourceOperationResult<undefined> {
    if (
      !this.snapshot ||
      accountIds.some(
        (id) => !this.snapshot?.accounts.some((item) => item.id === id && !item.archivedAt),
      )
    ) {
      return {
        success: false,
        error: { code: 'RESOURCE_NOT_FOUND', message: '运营矩阵中包含不存在或已归档的账号' },
      }
    }
    return { success: true, data: undefined }
  }

  private getConnection(accountId: string): WebResourceConnection | null {
    if (!this.snapshot) return null
    let account = this.snapshot.accounts.find((item) => item.id === accountId)
    const visited = new Set<string>()
    while (account?.mergedIntoAccountId && !visited.has(account.id)) {
      visited.add(account.id)
      account = this.snapshot.accounts.find((item) => item.id === account?.mergedIntoAccountId)
    }
    if (!account || account.archivedAt) return null
    const website = this.snapshot.websites.find((item) => item.id === account.websiteId)
    const principal = this.snapshot.principals.find((item) => item.id === account.principalId)
    return website && principal
      ? {
          website: structuredClone(website),
          principal: structuredClone(principal),
          account: structuredClone(account),
        }
      : null
  }

  private getConnectionByProfile(browserProfileId: string): WebResourceConnection | null {
    const account = this.snapshot?.accounts.find(
      (item) => !item.archivedAt && item.browserProfileId === browserProfileId,
    )
    return account ? this.getConnection(account.id) : null
  }

  private draftNotFound<T>(): WebResourceOperationResult<T> {
    return {
      success: false,
      error: { code: 'DRAFT_NOT_FOUND', message: '网站账号草稿不存在或已经处理' },
    }
  }

  private async removeDraftBestEffort(draftId: string): Promise<void> {
    const remaining = this.drafts.filter((item) => item.id !== draftId)
    this.drafts = remaining
    try {
      await this.draftStore.save(remaining)
    } catch (error) {
      console.warn('[WebResourceService] 正式资源已保存，草稿索引将在下次启动时回收:', error)
    }
  }

  private unavailable<T>(): WebResourceOperationResult<T> {
    return {
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE', message: '网站与账号服务尚未就绪' },
    }
  }

  private async mutate<T>(
    operation: () => Promise<WebResourceOperationResult<T>>,
  ): Promise<WebResourceOperationResult<T>> {
    let resolveResult: ((result: WebResourceOperationResult<T>) => void) | undefined
    const result = new Promise<WebResourceOperationResult<T>>((resolve) => {
      resolveResult = resolve
    })
    const mutate = async (): Promise<void> => {
      try {
        resolveResult?.(await operation())
      } catch (error) {
        resolveResult?.(publicError(error))
      }
    }
    this.mutationQueue = this.mutationQueue.then(mutate, mutate)
    await this.mutationQueue
    return result
  }

  private mutateConnection(
    operation: () => Promise<WebResourceOperationResult<WebResourceConnection>>,
  ): Promise<WebResourceOperationResult<WebResourceConnection>> {
    return this.mutate(operation)
  }
}
