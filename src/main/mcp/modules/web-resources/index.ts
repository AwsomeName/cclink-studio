import { AGENT_NAVIGATION_TIMEOUT_MS } from '../../../browser/navigation-options'
import { projectIdentity } from '../../../agent-core/tools/workspace-identity'
import { accountNavigationScope, interactiveBrowserWorkspace } from '../browser/site-login'
import { browserTaskGoal } from '../../../browser/browser-task-goal'
import type { WebResourceService } from '../../../web-resources/web-resource-service'
import type { BrowserManager } from '../../../browser/browser-manager'
import type { BrowserTaskRuntime } from '../../../browser/browser-task-runtime'
import type { AgentWebResourceLaunchCoordinator } from '../../../web-resources/agent-web-resource-launch-coordinator'
import type { WebAffairService } from '../../../web-affairs/web-affair-service'
import type { ArticlePublishingBrowserPolicy } from '../../../article-publishing/article-publishing-browser-policy'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../../types'

const TOOLS: ToolDefinition[] = [
  {
    name: 'web_accounts_list',
    description:
      '只读列出用户已登记到 Studio 的网站、账号名称、业务主体、角色、用户确认的登录状态和运营矩阵。不会返回密码、Cookie、Token、登录提示、Browser Profile 或网页内容，也不会打开或操作账号。',
    inputSchema: {
      type: 'object',
      properties: {
        includeArchived: {
          type: 'boolean',
          description: '是否包含已归档账号和运营矩阵，默认 false',
        },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'web_account_open',
    description:
      '在当前项目另开后台标签页，沿用用户明确指定的已保存账号的登录环境，后续操作绑定该页。只接收 web_accounts_list 核对的唯一 accountId。以网页实际显示核验登录状态。操作已挂载原页无需重开。不会返回密码、Cookie、Token、登录提示或 Browser Profile。',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'web_accounts_list 返回的账号 ID' },
        affairId: { type: 'string', description: '可选：结构化网页事务 UUID' },
        attemptId: { type: 'string', description: '可选：与 affairId 同时提供的当前 Attempt UUID' },
      },
      required: ['accountId'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
]

interface WebResourceToolExecutionDependencies {
  launchCoordinator: AgentWebResourceLaunchCoordinator
  browserManager: BrowserManager
  browserTaskRuntime: BrowserTaskRuntime
  webAffairService?: WebAffairService
  resolveWorkspaceId?: (workspacePath: string) => Promise<string | null>
  articlePublishingBrowserPolicy?: ArticlePublishingBrowserPolicy
}

export class WebResourceToolModule implements ToolModule {
  readonly name = 'web-resources'
  readonly tools = TOOLS

  constructor(
    private readonly service: WebResourceService,
    private readonly execution?: WebResourceToolExecutionDependencies,
  ) {}

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    if (toolName === 'web_account_open') return this.openAccount(params, context)
    if (toolName !== 'web_accounts_list') throw new Error(`未知网站账号工具: ${toolName}`)

    const snapshot = this.service.getSnapshot()
    if (!snapshot.success) return snapshot

    const includeArchived = params['includeArchived'] === true
    const websites = new Map(snapshot.data.websites.map((website) => [website.id, website]))
    const principals = new Map(
      snapshot.data.principals.map((principal) => [principal.id, principal]),
    )
    const visibleAccounts = snapshot.data.accounts.filter(
      (account) => includeArchived || !account.archivedAt,
    )

    const accounts = visibleAccounts
      .map((account) => {
        const website = websites.get(account.websiteId)
        const principal = principals.get(account.principalId)
        return {
          accountId: account.id,
          accountName: account.label,
          websiteName: website?.name ?? '未知网站',
          websiteOrigin: website?.origin ?? null,
          principalName: principal?.name ?? '未知主体',
          principalKind: principal?.kind ?? null,
          role: account.role ?? null,
          loginStatus: account.loginConfirmedAt ? 'user-confirmed' : 'not-confirmed',
          loginConfirmedAt: account.loginConfirmedAt ?? null,
          archived: Boolean(account.archivedAt),
        }
      })
      .sort(
        (left, right) =>
          left.websiteName.localeCompare(right.websiteName, 'zh-CN') ||
          left.accountName.localeCompare(right.accountName, 'zh-CN'),
      )

    const visibleAccountIds = new Set(visibleAccounts.map((account) => account.id))
    const accountNames = new Map(
      accounts.map((account) => [account.accountId, account.accountName]),
    )
    const accountGroups = snapshot.data.accountGroups
      .filter((group) => includeArchived || !group.archivedAt)
      .map((group) => ({
        groupId: group.id,
        name: group.name,
        revision: group.revision,
        members: group.accountIds
          .filter((accountId) => includeArchived || visibleAccountIds.has(accountId))
          .map((accountId) => ({
            accountId,
            accountName: accountNames.get(accountId) ?? '已归档账号',
          })),
        archived: Boolean(group.archivedAt),
      }))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))

    return {
      success: true,
      data: {
        revision: snapshot.data.revision,
        accountCount: accounts.length,
        accounts,
        accountGroups,
        notice:
          '这是登记元数据和用户确认记录，不是实时网页身份校验；读取结果不授予打开或操作账号的权限。',
      },
    }
  }

  private async openAccount(
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    if (!this.execution) throw new Error('网站账号执行能力当前不可用')
    if (context?.scheduledTaskPolicy) throw new Error('定时任务当前不能打开网站账号')
    if (!context?.conversationId || context.trustedWorkspace?.kind !== 'local') {
      throw new Error('只有绑定本地项目的交互式 Agent 会话可以打开网站账号')
    }
    const accountId = typeof params['accountId'] === 'string' ? params['accountId'] : ''
    if (!accountId) throw new Error('accountId 不能为空')
    const affairId = typeof params['affairId'] === 'string' ? params['affairId'] : ''
    const attemptId = typeof params['attemptId'] === 'string' ? params['attemptId'] : ''
    if (Boolean(affairId) !== Boolean(attemptId)) {
      throw new Error('affairId 和 attemptId 必须同时提供')
    }

    const launch = this.service.resolveLaunch(accountId)
    if (!launch.success) return launch
    const snapshot = this.service.getSnapshot()
    if (!snapshot.success) return snapshot
    const account = snapshot.data.accounts.find(
      (candidate) => candidate.id === accountId && !candidate.archivedAt,
    )
    if (!account) throw new Error('网站账号不存在或已归档')
    const website = snapshot.data.websites.find((candidate) => candidate.id === account.websiteId)
    const principal = snapshot.data.principals.find(
      (candidate) => candidate.id === account.principalId,
    )

    // Article publishing launches and binds its BrowserTask in main before the Agent
    // receives tools. Models may still defensively call web_account_open. Make that call
    // idempotent for the exact current run; cancelling it here would destroy the binding
    // and leave a resumed Attempt with an Agent but no usable BrowserTask.
    const workspaceKey = context.trustedWorkspace.workspaceKey
    const currentTask = this.execution.browserTaskRuntime.getActiveTaskForConversation(
      context.conversationId,
      workspaceKey,
    )
    if (
      affairId &&
      attemptId &&
      context.agentRunId &&
      currentTask?.correlation?.agentRunId === context.agentRunId &&
      currentTask.correlation.accountId === accountId &&
      currentTask.correlation.affairId === affairId &&
      currentTask.correlation.affairAttemptId === attemptId
    ) {
      return {
        success: true,
        data: {
          accountId,
          accountName: account.label,
          websiteName: website?.name ?? '未知网站',
          websiteOrigin: new URL(launch.data.entryUrl).origin,
          principalName: principal?.name ?? '未知主体',
          tabId: currentTask.tabId,
          browserTaskId: currentTask.id,
          loginStatus: account.loginConfirmedAt ? 'user-confirmed' : 'not-confirmed',
          notice: '当前发布任务已绑定该账号和可见 Tab；沿用现有 BrowserTask。',
        },
      }
    }

    const runtime = this.execution.browserTaskRuntime
    const assertCurrent = () => {
      context.abortSignal?.throwIfAborted()
      const task = runtime.getActiveTaskForConversation(context.conversationId!, workspaceKey)
      if (
        task?.id !== currentTask?.id ||
        (task &&
          (task.status !== 'running' ||
            task.reobservationRequired ||
            task.correlation?.affairId ||
            (task.correlation?.agentRunId && task.correlation.agentRunId !== context.agentRunId)))
      )
        throw new Error('网页任务已暂停、变化或绑定特定页面，未替换目标')
      const previous = context.agentRunId
        ? runtime.getTaskForAgentRun?.(context.conversationId!, context.agentRunId, workspaceKey)
        : null
      if (previous?.status === 'cancelled' || previous?.status === 'failed')
        throw new Error('本轮浏览器任务已中断，请重新发起任务')
    }
    assertCurrent()
    const manager = this.execution.browserManager
    const interactive = !affairId && interactiveBrowserWorkspace(context)
    let opened: { tabId: string }
    if (interactive) {
      if (currentTask?.correlation?.accountId !== accountId)
        runtime.assertAccountAvailable(accountId)
      const tabId = await manager.openWorkspaceTab(
        workspaceKey,
        'about:blank',
        context.abortSignal,
        {
          profileId: launch.data.browserProfileId,
          accountId,
        },
      )
      try {
        assertCurrent()
        const current = this.service.resolveLaunch(accountId)
        if (
          !current.success ||
          current.data.browserProfileId !== launch.data.browserProfileId ||
          current.data.entryUrl !== launch.data.entryUrl ||
          manager.getViewWorkspaceKey(tabId) !== workspaceKey ||
          manager.getViewAccountId(tabId) !== accountId ||
          manager.getViewProfileId(tabId) !== launch.data.browserProfileId ||
          manager.getCurrentURL(tabId) !== 'about:blank'
        )
          throw Error('账号 Tab 未能绑定到预期项目和隔离登录环境')
        if (currentTask?.correlation?.accountId !== accountId)
          runtime.assertAccountAvailable(accountId)
      } catch (error) {
        if (manager.getCurrentURL(tabId) === 'about:blank' && !runtime.getActiveTaskForTab(tabId))
          await manager.closeAgentView(tabId).catch(() => undefined)
        throw error
      }
      opened = { tabId }
    } else {
      opened = await this.execution.launchCoordinator.requestLaunch(
        { kind: 'local', path: projectIdentity(context.trustedWorkspace) },
        launch.data,
      )
      const bound = await this.execution.browserManager.waitForViewBinding(
        opened.tabId,
        context.trustedWorkspace.workspaceKey,
        launch.data.browserProfileId,
        accountId,
        launch.data.entryUrl,
        context.abortSignal,
      )
      if (!bound) throw new Error('账号 Tab 未能绑定到预期项目和隔离登录环境')
    }

    const origin = new URL(launch.data.entryUrl).origin
    const articleOrigins =
      affairId && attemptId
        ? await this.execution.articlePublishingBrowserPolicy?.resolveAllowedOrigins({
            workspacePath: projectIdentity(context.trustedWorkspace),
            affairId,
            attemptId,
            accountId,
          })
        : null
    if (articleOrigins?.length === 0) {
      throw new Error('文章发布任务状态已过期或与当前 Agent 不一致')
    }
    assertCurrent()
    const task = this.execution.browserTaskRuntime.startTask({
      tabId: opened.tabId,
      goal: browserTaskGoal(context.agentGoal, `办理 ${website?.name ?? account.label} 网页事务`),
      correlation: {
        workspaceKey: context.trustedWorkspace.workspaceKey,
        conversationId: context.conversationId,
        agentRunId: context.agentRunId ?? null,
        agentSessionRef: null,
        profileId: launch.data.browserProfileId,
        accountId,
        ...(articleOrigins
          ? { allowedOrigins: articleOrigins }
          : accountNavigationScope(
              launch.data.entryUrl,
              !affairId && Boolean(interactiveBrowserWorkspace(context)),
            )),
        ...(affairId && attemptId ? { affairId, affairAttemptId: attemptId } : {}),
      },
    })
    if (currentTask) runtime.finishTask(currentTask.id)
    this.execution.browserManager.onAgentTaskStarted?.(task.tabId, task.id)
    if (interactive) {
      manager.bindProjectTask(task.tabId, task.id, workspaceKey)
      try {
        await manager.navigate(task.tabId, launch.data.entryUrl, {
          signal: context.abortSignal,
          timeoutMs: AGENT_NAVIGATION_TIMEOUT_MS,
        })
        context.abortSignal?.throwIfAborted()
      } catch (error) {
        runtime.cancelTask(task.id)
        throw error
      }
    }
    if (affairId && attemptId) {
      if (!this.execution.webAffairService || !this.execution.resolveWorkspaceId) {
        this.execution.browserTaskRuntime.cancelTask(task.id)
        throw new Error('网页事务关联服务当前不可用')
      }
      const workspaceId = await this.execution.resolveWorkspaceId(
        projectIdentity(context.trustedWorkspace),
      )
      if (!workspaceId || !context.agentRunId) {
        this.execution.browserTaskRuntime.cancelTask(task.id)
        throw new Error('当前 Agent Run 无法绑定网页事务')
      }
      const boundAffair = await this.execution.webAffairService.bindAttempt(
        {
          workspaceRef: { kind: 'local', path: projectIdentity(context.trustedWorkspace) },
          affairId,
          attemptId,
          tabId: opened.tabId,
          conversationId: context.conversationId,
          agentRunId: context.agentRunId,
          browserTaskRunId: task.id,
        },
        workspaceId,
      )
      if (!boundAffair.success) {
        this.execution.browserTaskRuntime.cancelTask(task.id)
        throw new Error(boundAffair.error.message)
      }
      this.execution.browserTaskRuntime.updateCorrelation(task.id, {
        affairId,
        affairNodeId: boundAffair.data.flow.nodes[0]?.id,
        affairAttemptId: attemptId,
      })
    }
    return {
      success: true,
      data: {
        accountId,
        accountName: account.label,
        websiteName: website?.name ?? '未知网站',
        websiteOrigin: origin,
        principalName: principal?.name ?? '未知主体',
        tabId: opened.tabId,
        browserTaskId: task.id,
        loginStatus: account.loginConfirmedAt ? 'user-confirmed' : 'not-confirmed',
        notice: '账号已在当前项目的后台 Tab 中打开；登录状态仍需以网页当前显示为准。',
      },
    }
  }
}

/** Only explicitly verified first-party account and publishing entry points. */
export { accountNavigationOrigins } from '../../../web-resources/account-navigation-origins'
