/**
 * 浏览器工具模块
 *
 * 提供 44 个 Playwright 浏览器自动化工具。
 * 实现统一的 ToolModule 接口，可注册到 McpToolHost。
 */

import type {
  ToolModule,
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionPolicy,
} from '../../types'
import type { PlaywrightBridge } from '../../../playwright/playwright-bridge'
import { executePlaywrightAction } from '../../../playwright/playwright-actions'
import { safeControlUrl } from '../../../playwright/browser-controls'
import type { BrowserTaskRuntime } from '../../../browser/browser-task-runtime'
import type { BrowserManager } from '../../../browser/browser-manager'
import { AGENT_NAVIGATION_TIMEOUT_MS } from '../../../browser/navigation-options'
import { browserWorkspaceError, classifyBrowserError } from '../../../browser/browser-task-errors'
import {
  redactBrowserActionUrl,
  summarizeBrowserActionParams,
} from '../../../browser/browser-task-runtime'
import { browserTaskGoal } from '../../../browser/browser-task-goal'
import type { BrowserTaskRun } from '../../../../shared/ipc/browser'
import {
  allowsAccountNavigation,
  browserSiteKey,
} from '../../../../shared/web-resources/browser-site-key'
import {
  accountNavigationScope,
  interactiveBrowserWorkspace,
  resolveAgentSiteLogin,
} from './site-login'
import type { WebResourceService } from '../../../web-resources/web-resource-service'
import type { ArticlePublishingBrowserPolicy } from '../../../article-publishing/article-publishing-browser-policy'
import type { FileService } from '../../../fs/file-service'
import { localFileWorkspace } from '../../../agent-core/tools/run-access'
import { XIAOHONGSHU_PUBLISH_SELECTOR } from '../../../article-publishing/xiaohongshu-publish-control'
import { isJuejinSettingsEntry } from '../../../article-publishing/juejin-settings-entry'
import { isZhihuCreatorEntry } from '../../../article-publishing/zhihu-creator-entry'
import { isDefinitelyRejectedUploadError } from '../../../article-publishing/publishing-platform-contract'

const UNSAFE_PAGE_ACTIONS = new Set([
  'evaluate',
  'getCookies',
  'setCookie',
  'clearCookies',
  'getNetworkLogs',
  'interceptRequest',
  'mockResponse',
  'clearIntercepts',
  'setAutoDialog',
  'mouseClick',
  'frameExecute',
  'getConsoleLogs',
])
const ACCOUNT_ONLY_RESTRICTIONS = new Set([
  'closeTab',
  'switchTab',
  'listTabs',
  'listFrames',
  'waitForPopup',
])
// ADR 0065：用户指定页面后，普通页面操作沿用这次任务的授权，与是否已命名账号无关。
const PAGE_INTERACTIONS = new Set([
  'newTab',
  'navigate',
  'goBack',
  'goForward',
  'reload',
  'click',
  'press',
  'pressKey',
  'fill',
  'select',
  'check',
  'uncheck',
  'hover',
  'scroll',
  'dragDrop',
  'mouseMove',
  'screenshot',
  'extract',
  'title',
  'inputValue',
  'getTabInfo',
  'waitForSelector',
  'waitForNavigation',
])
export const BROWSER_REOBSERVATION_ACTIONS = new Set([
  'screenshot',
  'extract',
  'title',
  'inputValue',
  'waitForSelector',
  'waitForNavigation',
  'frameContent',
])

class BrowserAutomationUnavailableError extends Error {
  readonly code = 'browser_automation_unavailable'

  constructor(
    message: string,
    readonly commandDispatched: boolean,
  ) {
    super(message)
    this.name = 'BrowserAutomationUnavailableError'
  }
}

class BrowserActionResultUnknownError extends Error {
  readonly code = 'action_result_unknown_after_disconnect'

  constructor(message: string) {
    super(message)
    this.name = 'BrowserActionResultUnknownError'
  }
}

/**
 * 44 个浏览器工具定义
 *
 * 工具名以 browser_ 为前缀，通过 toolNameToActionType() 映射到
 * executePlaywrightAction 的 action type。
 */
const BROWSER_TOOL_DEFINITIONS: ToolDefinition[] = [
  // ── 只读工具 ──────────────────────────────
  {
    name: 'browser_screenshot',
    description:
      '截取当前页面的屏幕截图，返回可直接查看的 PNG 图像，用于核验页面和图片；截图本身不证明发布成功',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_extract',
    description:
      '提取页面内容。selector 指定可见范围；controls=true 返回该范围最多80个实际链接和控件选择器（不含输入值），适合寻找真实导航和编辑入口，禁止猜地址。默认返回可见文本，最多20000字符；truncated=true 时缩小 selector 范围，不用 shell 读取临时文件。请指定 selector，如 body，不返回整页 HTML。',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器，请指定可见范围' },
        controls: { type: 'boolean', description: '只读提取有界链接与控件元数据；不读取表单值' },
        xiaohongshuDraftTitle: {
          type: 'string',
          description:
            '仅小红书创作后台：配合 selector=body 只读识别当前账号下此完整标题的唯一已保存本地草稿，返回草稿 UUID、账号 UID 和图片元数据；不读取凭证、不创建或修改草稿。不可用于替换已有发布任务的原稿 ID。',
        },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_title',
    description: '获取当前页面的标题',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_input_value',
    description: '获取匹配 CSS 选择器的输入框的当前值',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string', description: 'CSS 选择器' } },
      required: ['selector'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_wait_for_selector',
    description: '等待匹配 CSS 选择器的元素出现在页面上',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器' },
        timeout: { type: 'number', description: '超时时间（毫秒），默认 5000' },
      },
      required: ['selector'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },

  // ── 导航工具 ──────────────────
  {
    name: 'browser_navigate',
    description:
      '本地交互任务可直接打开普通网页。同站导航保留当前登录，未绑定或跨站时按项目同站默认登录打开后台页。要操作原页请用户挂载，要切换账号用 web_account_open 打开用户明确指定的已保存账号。',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: '目标 URL' } },
      required: ['url'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_go_back',
    description: '浏览器后退到上一页',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_go_forward',
    description: '浏览器前进到下一页',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_reload',
    description:
      '刷新当前页面。加载异常时可用 ignoreCache=true 强制从网络刷新；不删除 Cookie 或登录态。刷新会使旧页面证据失效，必须重新读取。',
    inputSchema: { type: 'object', properties: { ignoreCache: { type: 'boolean' } } },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },

  // ── 交互工具（写入操作） ──────────────────
  {
    name: 'browser_click',
    description:
      '点击页面上匹配 Playwright 选择器的唯一可见元素。同名控件可能包含屏幕外副本，优先使用 browser_extract controls 返回的精确 selector 与 inViewport=true 目标；inViewport 仅表示与视口相交，不保证可点击，不得用 force 绕过遮挡或最终提交保护。小红书原编辑页的闭合 Shadow DOM 暂存按钮使用已有有界选择器 xhs-publish-btn[save-text="暂存离开"]，Studio 会核验唯一性、可用性和实际点击目标；最终发布仍必须走文章发布事务。',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'Playwright 选择器' },
      },
      required: ['selector'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_fill',
    description: '在匹配 CSS 选择器的输入框中填写文本（会先清空已有内容）',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器' },
        value: { type: 'string', description: '要填写的文本' },
      },
      required: ['selector', 'value'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_select',
    description: '在下拉选择框中选择指定选项',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器' },
        value: { type: 'string', description: '要选择的选项值' },
      },
      required: ['selector', 'value'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_check',
    description: '勾选匹配 CSS 选择器的复选框或单选按钮',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string', description: 'CSS 选择器' } },
      required: ['selector'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_uncheck',
    description: '取消勾选匹配 CSS 选择器的复选框',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string', description: 'CSS 选择器' } },
      required: ['selector'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_press',
    description: '在匹配 CSS 选择器的元素上模拟按键',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器' },
        key: { type: 'string', description: '按键名称，如 Enter、Tab、Escape' },
      },
      required: ['selector', 'key'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },

  // ── 高级交互工具 ───────
  {
    name: 'browser_hover',
    description: '将鼠标悬停在匹配 CSS 选择器的元素上（触发下拉菜单、tooltip 等）',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string', description: 'CSS 选择器' } },
      required: ['selector'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_scroll',
    description: '滚动页面或指定元素。支持上下左右四个方向',
    inputSchema: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          description: '滚动方向：up、down、left、right，默认 down',
          enum: ['up', 'down', 'left', 'right'],
        },
        amount: { type: 'number', description: '滚动距离（像素），默认 300' },
        selector: { type: 'string', description: '可选，滚动指定元素而非整个页面' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_upload_file',
    description: '上传本地文件到网页的文件选择控件。用于上传照片、文档、代码压缩包等',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: '文件输入框（input[type=file]）的 CSS 选择器' },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: '要上传的本地文件绝对路径数组',
        },
      },
      required: ['selector', 'paths'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_wait_for_navigation',
    description: '等待页面导航完成（点击提交按钮、链接跳转后使用）。等待 DOM 加载和网络空闲',
    inputSchema: {
      type: 'object',
      properties: {
        timeout: { type: 'number', description: '超时时间（毫秒），默认 10000' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_press_key',
    description:
      '在页面上按下键盘按键（不需要指定元素）。用于 Tab 切换字段、Enter 提交、Escape 关闭弹窗、组合键等',
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: '按键名称，如 Tab、Enter、Escape、ArrowDown、Control+a',
        },
      },
      required: ['key'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_drag_drop',
    description: '将一个元素拖拽到另一个元素上（用于拖拽上传等场景）',
    inputSchema: {
      type: 'object',
      properties: {
        sourceSelector: { type: 'string', description: '被拖拽元素的 CSS 选择器' },
        targetSelector: { type: 'string', description: '目标放置区域的 CSS 选择器' },
      },
      required: ['sourceSelector', 'targetSelector'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },

  // ── 潜在破坏性工具 ──────────────────────
  {
    name: 'browser_evaluate',
    description: '在页面上下文中执行 JavaScript 表达式并返回结果',
    inputSchema: {
      type: 'object',
      properties: { expression: { type: 'string', description: '要执行的 JavaScript 表达式' } },
      required: ['expression'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },

  // ── 对话框处理 ──────────────────────
  {
    name: 'browser_handle_dialog',
    description:
      '处理弹出的对话框（alert/confirm/prompt）。可以接受或关闭对话框，对 prompt 类型可输入文本',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '操作：accept（确认）或 dismiss（取消）',
          enum: ['accept', 'dismiss'],
        },
        text: {
          type: 'string',
          description: '对 prompt 对话框输入的文本（仅 prompt 类型需要）',
        },
      },
      required: ['action'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_set_auto_dialog',
    description: '设置自动处理所有后续对话框。默认为自动确认（accept），可改为自动取消（dismiss）',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '自动处理模式：accept（自动确认）或 dismiss（自动取消）',
          enum: ['accept', 'dismiss'],
        },
        text: {
          type: 'string',
          description: '对 prompt 对话框自动输入的文本',
        },
      },
      required: ['action'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },

  // Cookie 值属于 Browser 主进程秘密，不向通用 Agent 暴露读取或写入工具。
  {
    name: 'browser_clear_cookies',
    description: '清除 Cookie。不传参数清除所有；可按精确 name、domain 和 path 身份缩小清理范围',
    inputSchema: {
      type: 'object',
      properties: {
        names: {
          type: 'array',
          items: { type: 'string' },
          description: '要清除的 Cookie 名称列表',
        },
        domain: { type: 'string', description: '只清除精确匹配该域名的 Cookie' },
        path: { type: 'string', description: '只清除精确匹配该路径的 Cookie' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },

  // ── 网络拦截 ──────────────────────
  {
    name: 'browser_intercept_request',
    description:
      '拦截匹配 URL 模式的网络请求。可阻止请求（block）、修改请求头（modify）或放行（continue）',
    inputSchema: {
      type: 'object',
      properties: {
        urlPattern: {
          type: 'string',
          description: 'URL 匹配模式（支持 glob 通配符，如 **/*.png）',
        },
        action: {
          type: 'string',
          description: '拦截行为：block（阻止）、modify（修改请求头后继续）、continue（放行）',
          enum: ['block', 'modify', 'continue'],
        },
        headers: {
          type: 'object',
          description: '修改请求时要设置的请求头（仅 action=modify 时生效）',
        },
      },
      required: ['urlPattern', 'action'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_mock_response',
    description: '模拟接口响应。拦截匹配 URL 的请求并返回自定义的状态码、响应体和头信息',
    inputSchema: {
      type: 'object',
      properties: {
        urlPattern: { type: 'string', description: 'URL 匹配模式' },
        statusCode: { type: 'number', description: '响应状态码，默认 200' },
        body: { type: 'string', description: '响应体内容' },
        contentType: { type: 'string', description: 'Content-Type，默认 application/json' },
        headers: {
          type: 'object',
          description: '额外的响应头',
        },
      },
      required: ['urlPattern'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_get_network_logs',
    description: '获取捕获的网络请求日志。可传入 filter 参数按 URL 子串过滤',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: '按 URL 子串过滤日志' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_clear_intercepts',
    description: '清除所有已注册的请求拦截规则',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },

  // ── 多 Tab 管理 ──────────────────────
  {
    name: 'browser_new_tab',
    description:
      '在后台新建独立任务页并将后续操作切到新页，不改变用户当前标签。本地交互任务另开同站页面时沿用已绑定页的登录环境。未绑定或跨站时沿用目标站点的项目同站默认登录，可用 web_account_open 打开用户明确指定的已保存账号。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '可选，新标签页打开的 URL' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_close_tab',
    description: '关闭本轮 Agent 创建的网页，不能关闭用户原有的标签页',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: '要关闭的标签页 ID' },
      },
      required: ['tabId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_list_tabs',
    description: '列出所有打开的浏览器标签页，返回每个标签页的 ID、URL 和标题',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_switch_tab',
    description: '切换自动化目标到本轮任务页或其子页，不切换用户当前标签',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: '要切换到的标签页 ID' },
      },
      required: ['tabId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_get_tab_info',
    description:
      '获取任务绑定标签页的ID、URL、标题。openedPageUrls只含该账号当前Tab自行打开的同源子页及知乎专栏新建页，可据此在原任务Tab导航核验；不会切换绑定，也不列举其他Tab。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },

  // ── 文件下载 ──────────────────────
  {
    name: 'browser_wait_for_download',
    description:
      '等待文件下载事件触发。返回下载 ID 和文件名，后续可用 save_download 保存到指定路径',
    inputSchema: {
      type: 'object',
      properties: {
        timeout: { type: 'number', description: '等待超时时间（毫秒），默认 30000' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_download_info',
    description: '获取已捕获下载的详细信息（文件名、URL）',
    inputSchema: {
      type: 'object',
      properties: {
        downloadId: { type: 'string', description: '下载 ID（由 wait_for_download 返回）' },
      },
      required: ['downloadId'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_save_download',
    description: '将已捕获的下载保存到本地指定路径',
    inputSchema: {
      type: 'object',
      properties: {
        downloadId: { type: 'string', description: '下载 ID' },
        path: { type: 'string', description: '保存到本地的绝对路径' },
      },
      required: ['downloadId', 'path'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },

  // ── iframe / Frame ──────────────────────
  {
    name: 'browser_list_frames',
    description: '列出当前页面中所有的 iframe 和 frame，返回每个 frame 的名称和 URL',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'browser_frame_execute',
    description: '在指定的 iframe 中执行操作（点击、填写等）。需要 iframe 的 CSS 选择器',
    inputSchema: {
      type: 'object',
      properties: {
        frameSelector: { type: 'string', description: 'iframe 元素的 CSS 选择器' },
        frameAction: {
          type: 'string',
          description: '要执行的操作：click 或 fill',
          enum: ['click', 'fill'],
        },
        selector: { type: 'string', description: 'iframe 内部元素的 CSS 选择器' },
        value: { type: 'string', description: '填写文本（frameAction=fill 时需要）' },
      },
      required: ['frameSelector', 'frameAction', 'selector'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_frame_content',
    description:
      '提取指定 iframe 的内容。优先用已签发的 frameSelector；也可通过 frameUrl 或 frameName 定位 iframe',
    inputSchema: {
      type: 'object',
      properties: {
        frameSelector: {
          type: 'string',
          description: '已识别 iframe 元素的 CSS selector；使用时还须提供内部 selector',
        },
        frameUrl: { type: 'string', description: '通过 URL 子串匹配 iframe' },
        frameName: { type: 'string', description: '通过 name 属性匹配 iframe' },
        selector: { type: 'string', description: '可选，只提取 iframe 中特定元素的文本' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },

  // ── 控制台日志 ──────────────────────
  {
    name: 'browser_get_console_logs',
    description: '获取页面的控制台日志（console.log、warn、error、info），用于调试页面问题',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },

  // ── 弹窗处理 ──────────────────────
  {
    name: 'browser_wait_for_popup',
    description: '等待弹窗（window.open）打开，返回新弹窗的 tabId 和 URL',
    inputSchema: {
      type: 'object',
      properties: {
        timeout: { type: 'number', description: '等待超时时间（毫秒），默认 5000' },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },

  // ── 坐标鼠标操作 ──────────────────────
  {
    name: 'browser_mouse_click',
    description: '在页面指定坐标位置点击。适用于无法用 CSS 选择器定位元素的场景',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '点击的 X 坐标' },
        y: { type: 'number', description: '点击的 Y 坐标' },
        button: {
          type: 'string',
          description: '鼠标按键：left、right、middle，默认 left',
          enum: ['left', 'right', 'middle'],
        },
        clickCount: { type: 'number', description: '点击次数，默认 1（双击为 2）' },
      },
      required: ['x', 'y'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'browser_mouse_move',
    description: '将鼠标移动到页面指定坐标位置',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '目标 X 坐标' },
        y: { type: 'number', description: '目标 Y 坐标' },
      },
      required: ['x', 'y'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

/**
 * MCP 工具名 → Playwright action type 映射
 *
 * browser_navigate → navigate
 * browser_wait_for_selector → waitForSelector
 */
export function toolNameToActionType(toolName: string): string {
  const withoutPrefix = toolName.replace(/^browser_/, '')
  return withoutPrefix.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
}

/**
 * 浏览器工具模块
 *
 * 实现 ToolModule 接口，将 44 个可向 Agent 暴露的 Playwright 操作
 * 封装为可注册到 McpToolHost 的工具模块。
 */
export class BrowserToolModule implements ToolModule {
  readonly name = 'browser'
  readonly tools: ToolDefinition[] = BROWSER_TOOL_DEFINITIONS

  constructor(
    private playwrightBridge: PlaywrightBridge,
    private browserTaskRuntime?: BrowserTaskRuntime | null,
    private browserManager?: BrowserManager | null,
    private webResourceService?: WebResourceService | null,
    private articlePublishingBrowserPolicy?: ArticlePublishingBrowserPolicy | null,
    private fileService?: FileService | null,
    private resolveWorkspaceId?: (path: string) => Promise<string | null>,
  ) {}

  async getExecutionPolicy(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<ToolExecutionPolicy | null> {
    const actionType = toolNameToActionType(toolName)
    const task = context?.conversationId
      ? this.browserTaskRuntime?.getActiveTaskForConversation(
          context.conversationId,
          context?.workspaceKey,
        )
      : null
    const pagePolicy =
      task?.correlation &&
      task.correlation.workspaceKey === context?.workspaceKey &&
      task.status === 'running' &&
      PAGE_INTERACTIONS.has(actionType)
        ? { requireConfirmation: false, authorizationSatisfied: true }
        : null
    if (!['click', 'press', 'pressKey', 'mouseClick', 'evaluate'].includes(actionType)) {
      return pagePolicy
    }
    const { tabId } = await this.resolveTargetTab(actionType, context)
    if (!tabId) return null

    if (task?.correlation?.accountId) {
      return {
        requireConfirmation: false,
        authorizationSatisfied: true,
      }
    }

    if (!this.playwrightBridge.onDemand)
      await this.syncVisibleTab(tabId, true).catch(() => undefined)
    const reason = await this.getV2exSubmissionConfirmationReason(
      actionType,
      params,
      this.getPageForTab(tabId),
      tabId,
    )
    if (!reason) return pagePolicy
    return {
      requireConfirmation: true,
      humanOnly: true,
      riskLevel: 'destructive',
      reason,
      allowAlways: false,
    }
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const scoped = this.playwrightBridge.onDemand
    // Only borrowed views must stop on normal host release as well as run cancellation.
    if (scoped && context?.sessionEndSignal)
      context = { ...context, abortSignal: context.sessionEndSignal }
    context?.abortSignal?.throwIfAborted()
    let actionType = toolNameToActionType(toolName)
    if (
      scoped &&
      (!context?.conversationId ||
        !context.agentRunId ||
        !context.sessionEndSignal ||
        context.workspaceKey === undefined ||
        !this.browserTaskRuntime ||
        !this.browserManager ||
        !this.tools.some((tool) => tool.name === toolName))
    )
      throw new Error('按需接管需要有效的工具会话和任务来源')
    if (actionType === 'getCookies' || actionType === 'setCookie') {
      throw new Error('通用 Agent 不开放 Cookie 读取或写入；请在可见浏览器中由用户管理登录态')
    }
    await this.assertLocalFileAccess(actionType, params, context)
    const workspace = interactiveBrowserWorkspace(context)
    const useSiteLogin = Boolean(workspace && this.resolveWorkspaceId && this.browserTaskRuntime)
    const target = await this.resolveTargetTab(actionType, context, useSiteLogin)
    const { workspaceKey, hasWorkspaceContext } = target
    let visibleTabId = target.tabId

    context?.abortSignal?.throwIfAborted()
    const previous = context?.conversationId
      ? this.browserTaskRuntime?.getActiveTaskForConversation(
          context.conversationId,
          context?.workspaceKey,
        )
      : null
    const blankDraftId =
      useSiteLogin && actionType === 'navigate' && previous && visibleTabId === previous.tabId
        ? this.browserManager?.getAgentBlankDraftId(previous.tabId, previous.id)
        : undefined
    const url = String(params.url ?? '')
    // An explicit cross-site request needs the destination's own partition, even when the
    // pinned page has a saved account. Never navigate the source profile into another site.
    const destination =
      useSiteLogin && (actionType === 'navigate' || actionType === 'newTab')
        ? browserSiteKey(url)
        : null
    const anotherSite =
      destination &&
      previous &&
      !previous.correlation?.affairId &&
      !blankDraftId &&
      this.needsIndependentSite(previous, destination)
    const openingSite =
      useSiteLogin &&
      (anotherSite ||
        (actionType === 'navigate' && (!visibleTabId || blankDraftId) && destination) ||
        (actionType === 'newTab' && !previous))
    if (openingSite && workspace && context) {
      if ((context.forceVisibleBrowser || context.browserAttachment) && !previous)
        throw new Error('挂载的网页已失效，请重新挂载')
      const manager = this.browserManager
      if (!manager || manager.getHostWorkspaceKey() === undefined)
        throw browserWorkspaceError('unavailable')
      const opened = await this.openSiteTask(
        workspace,
        url,
        toolName,
        context,
        previous,
        blankDraftId,
      )
      context.abortSignal?.throwIfAborted()
      const current = this.browserTaskRuntime?.getActiveTaskForConversation(
        context.conversationId!,
        context?.workspaceKey,
      )
      if (
        current?.id !== opened.id ||
        current.status !== 'running' ||
        current.reobservationRequired ||
        manager.getViewWorkspaceKey(opened.tabId) !== workspaceKey ||
        manager.getViewProfileId(opened.tabId) !== opened.correlation?.profileId ||
        manager.getViewAccountId(opened.tabId) !== (opened.correlation?.accountId ?? null) ||
        manager.getCurrentURL(opened.tabId) !== 'about:blank'
      )
        throw new Error('新标签任务或登录环境已变化，未执行导航')
      visibleTabId = opened.tabId
      // Load exactly once through the normal navigation guards, after acquiring the account lease.
      if (actionType === 'newTab' && (!url || url === 'about:blank'))
        return { tabId: visibleTabId, url: 'about:blank' }
      actionType = 'navigate'
    }
    if (actionType === 'newTab') {
      if (!this.browserManager || !hasWorkspaceContext)
        throw new Error('新建网页需要工作空间上下文')
      if (
        context?.articlePublishingPolicy ||
        context?.imageResearchPolicy ||
        (previous &&
          (previous.status !== 'running' ||
            previous.reobservationRequired ||
            previous.correlation?.affairId))
      )
        throw new Error('当前任务已暂停或绑定特定网页，不能替换目标')
      const source = this.resolveNewTabSource(previous, url, context)
      const tabId = source
        ? await this.browserManager.openWorkspaceTab(
            workspaceKey,
            url,
            context?.abortSignal,
            source,
          )
        : await this.browserManager.openWorkspaceTab(workspaceKey, url, context?.abortSignal)
      context?.abortSignal?.throwIfAborted()
      const current = context?.conversationId
        ? this.browserTaskRuntime?.getActiveTaskForConversation(
            context.conversationId,
            context?.workspaceKey,
          )
        : null
      if (
        current?.id !== previous?.id ||
        (current &&
          (current.status !== 'running' ||
            current.reobservationRequired ||
            current.correlation?.affairId))
      )
        throw new Error('新页已打开，原任务已变化，未切换操作目标')
      if (source) {
        const live = this.resolveNewTabSource(current, url, context)
        if (
          !live ||
          live.profileId !== source.profileId ||
          live.accountId !== source.accountId ||
          this.browserManager.getViewWorkspaceKey(tabId) !== workspaceKey ||
          this.browserManager.getViewProfileId(tabId) !== source.profileId ||
          this.browserManager.getViewAccountId(tabId) !== (source.accountId ?? null)
        )
          throw new Error('新页或来源网页登录环境已改变，未切换操作目标')
      }
      const task = this.ensureAgentBrowserTask(
        tabId,
        toolName,
        context,
        previous?.id,
        source?.accountId,
      )
      if (previous) this.browserTaskRuntime?.finishTask(previous.id)
      if (task) {
        if (
          task.correlation?.accountId &&
          this.browserManager.getCurrentURL(tabId) !== 'about:blank'
        )
          await this.assertAccountOrigin(task, tabId, actionType, context, 'after')
        const log = this.browserTaskRuntime!.startActionLog({
          taskRunId: task.id,
          tabId,
          action: actionType,
          paramsSummary: summarizeBrowserActionParams(actionType, params),
        })
        this.browserTaskRuntime!.succeedActionLog(log.id)
      }
      return { tabId, url: redactBrowserActionUrl(this.browserManager.getCurrentURL(tabId)) }
    }

    if (hasWorkspaceContext && !visibleTabId) {
      if (actionType === 'listTabs') {
        return {
          tabs: this.listWorkspaceTabs(workspaceKey),
          activeTabId: null,
        }
      }
      throw new Error(
        `浏览器资源未绑定到任务所属项目（workspace=${workspaceKey ?? 'global'}）。请用户挂载目标网页，或用 web_account_open 打开用户明确指定的已保存账号。可用 browser_navigate 按项目同站默认登录新建后台页。`,
      )
    }
    let expectedTask: BrowserTaskRun | undefined
    let grant: ReturnType<BrowserTaskRuntime['grantAutomation']> | undefined
    let scopedPage: ReturnType<PlaywrightBridge['getPage']> = null
    const assertCurrent = () => {
      if (!grant) return
      const identity = this.browserManager!.getViewRuntimeIdentity(grant.tabId)
      if (
        !grant.isCurrent() ||
        identity?.browserViewRuntimeGeneration !== grant.browserViewRuntimeGeneration ||
        identity.webContentsId !== grant.webContentsId ||
        this.browserManager!.getViewWorkspaceKey(grant.tabId) !== grant.workspaceKey ||
        this.browserManager!.getViewProfileId(grant.tabId) !== grant.profileId ||
        this.browserManager!.getViewAccountId(grant.tabId) !== grant.accountId ||
        (scopedPage && !this.playwrightBridge.isCurrentView(grant.tabId, scopedPage, grant.signal))
      )
        throw new Error('网页任务授权或绑定已失效')
    }
    const acquire = async () => {
      if (!grant) throw new Error('未取得网页任务授权')
      assertCurrent()
      scopedPage = await this.browserManager!.acquirePlaywrightView(grant)
      assertCurrent()
    }
    if (visibleTabId && actionType !== 'listTabs') {
      expectedTask = this.ensureAgentBrowserTask(visibleTabId, toolName, context)
      if (workspace && expectedTask && !expectedTask.correlation?.affairId)
        this.browserManager?.bindProjectTask?.(
          visibleTabId,
          expectedTask.id,
          workspace.workspaceKey,
        )
    }
    if (scoped && actionType !== 'listTabs') {
      if (
        !expectedTask ||
        !visibleTabId ||
        !context?.agentRunId ||
        !context.conversationId ||
        !context.abortSignal
      )
        throw new Error('缺少明确的网页任务授权')
      const task = this.browserTaskRuntime!.assertCanRunAction(visibleTabId)
      if (task?.id !== expectedTask.id) throw new Error('网页任务已变化')
      if (task.reobservationRequired && !BROWSER_REOBSERVATION_ACTIONS.has(actionType))
        throw new Error('必须先截图或读取当前页面，再继续操作')
      this.assertPageActionScope(task, actionType, params, context)
      if (task.correlation?.accountId)
        await this.assertAccountOrigin(task, visibleTabId, actionType, context, 'before')
      if (context.articlePublishingPolicy) {
        if (!this.articlePublishingBrowserPolicy) throw new Error('发布任务缺少页面核验服务')
        expectedTask = await this.articlePublishingBrowserPolicy.ensureTaskPage(task, context)
      }
      const view = this.browserManager!.getViewRuntimeIdentity(visibleTabId)
      if (!view) throw new Error('目标网页已关闭')
      grant = this.browserTaskRuntime!.grantAutomation(
        task.id,
        {
          conversationId: context.conversationId,
          agentRunId: context.agentRunId,
          workspaceKey,
          session: context.abortSignal,
        },
        view,
      )
      assertCurrent()
      if (
        requiresPlaywrightPage(actionType) &&
        !['closeTab', 'switchTab', 'waitForPopup'].includes(actionType)
      ) {
        try {
          await acquire()
        } catch (error) {
          if (!grant.isCurrent()) throw error
          throw new BrowserAutomationUnavailableError(
            `按需连接网页失败: ${error instanceof Error ? error.message : String(error)}`,
            false,
          )
        }
      }
    } else if (!scoped && visibleTabId) {
      try {
        await this.playwrightBridge.ensureConnected?.('tool_preflight')
        await this.syncVisibleTab(visibleTabId, requiresPlaywrightPage(actionType))
      } catch (error) {
        const task = context?.conversationId
          ? this.browserTaskRuntime?.getActiveTaskForConversation(
              context.conversationId,
              context?.workspaceKey,
            )
          : null
        if (task && task.id === expectedTask?.id) {
          this.browserTaskRuntime?.failTask(task.id, {
            reason: 'automation_unavailable',
            errorMessage: error instanceof Error ? error.message : String(error),
          })
        }
        throw new BrowserAutomationUnavailableError(
          `浏览器自动化连接恢复失败: ${error instanceof Error ? error.message : String(error)}`,
          false,
        )
      }
    }

    const page = scoped
      ? scopedPage
      : visibleTabId
        ? this.getPageForTab(visibleTabId)
        : this.playwrightBridge.getPage()
    const tabId =
      visibleTabId ?? (hasWorkspaceContext ? null : this.playwrightBridge.getActiveTabId())
    const correlatedTask = context?.conversationId
      ? this.browserTaskRuntime?.getActiveTaskForConversation(
          context.conversationId,
          context?.workspaceKey,
        )
      : null
    const mandatoryConfirmationReason = correlatedTask?.correlation?.accountId
      ? null
      : await this.getV2exSubmissionConfirmationReason(actionType, params, page, tabId)
    if (mandatoryConfirmationReason && context?.confirmationGranted !== true) {
      throw new Error(`${mandatoryConfirmationReason}，必须先取得本次用户确认`)
    }
    let actionLogId: string | null = null
    let activeTask: BrowserTaskRun | null = null
    let sideEffectCapability: { sideEffectKey: string; consumeAtDispatch?: true } | null = null
    if (tabId) {
      const task = this.browserTaskRuntime?.assertCanRunAction(tabId)
      if (expectedTask && task?.id !== expectedTask.id)
        throw new Error('网页任务已变化，未执行过期操作')
      if (task) {
        activeTask = task
        if (task.reobservationRequired && !BROWSER_REOBSERVATION_ACTIONS.has(actionType)) {
          throw new Error('上次浏览器动作结果未知；Agent 必须先截图或读取当前页面，再继续操作')
        }
        if (task.correlation?.accountId) {
          await this.assertAccountOrigin(task, tabId, actionType, context, 'before')
        }
        sideEffectCapability = await this.assertPageActionAllowed(
          task,
          actionType,
          params,
          page,
          context,
        )
        assertCurrent()
        const log = this.browserTaskRuntime!.startActionLog({
          taskRunId: task.id,
          tabId,
          action: toolNameToActionType(toolName),
          paramsSummary: summarizeBrowserActionParams(actionType, params),
        })
        actionLogId = log.id
      }
    }

    let dispatched = false
    const dispatchedGeneration = this.playwrightBridge.getConnectionGeneration?.() ?? 0
    let sideEffectConsumed = false
    let dispatchGuard: (() => void) | undefined
    let trustedBodyHtml: string | undefined
    let imageUpload: Awaited<ReturnType<ArticlePublishingBrowserPolicy['prepareImageUpload']>> =
      null
    let publicationSubmit: Awaited<
      ReturnType<ArticlePublishingBrowserPolicy['preparePublicationSubmit']>
    > = null
    let initialDraftSave: Awaited<
      ReturnType<ArticlePublishingBrowserPolicy['prepareInitialDraftSave']>
    > = null
    try {
      context?.abortSignal?.throwIfAborted()
      if (activeTask && sideEffectCapability) {
        initialDraftSave =
          (await this.articlePublishingBrowserPolicy?.prepareInitialDraftSave?.(
            activeTask,
            sideEffectCapability.sideEffectKey,
            page,
            context,
          )) ?? null
        publicationSubmit =
          (await this.articlePublishingBrowserPolicy?.preparePublicationSubmit?.(
            activeTask,
            sideEffectCapability.sideEffectKey,
            page,
            context,
          )) ?? null
        trustedBodyHtml = await this.articlePublishingBrowserPolicy?.prepareBodyWrite?.(
          activeTask,
          context,
        )
        imageUpload =
          (await this.articlePublishingBrowserPolicy?.prepareImageUpload?.(
            activeTask,
            sideEffectCapability.sideEffectKey,
            page,
            context,
          )) ?? null
        if (!sideEffectCapability.consumeAtDispatch) {
          await this.articlePublishingBrowserPolicy?.consumeSideEffect(
            activeTask,
            sideEffectCapability.sideEffectKey,
            context,
          )
          sideEffectConsumed = true
        }
      }
      const switching = activeTask && actionType === 'switchTab' && params.tabId !== tabId
      const targetId = String(params.tabId ?? '')
      const assertOwned = () => {
        if (!activeTask || !(switching || actionType === 'closeTab')) return
        if (
          !this.browserManager?.isAgentCreatedTab(targetId, activeTask.id) ||
          (targetId !== tabId && this.browserTaskRuntime?.getActiveTaskForTab(targetId))
        )
          throw new Error('只允许切换或关闭本轮 Agent 创建且未被其他任务占用的网页')
      }
      assertOwned()
      if (switching) await this.browserManager!.prepareAgentSwitch(targetId)
      if (activeTask && !sideEffectCapability) {
        await this.articlePublishingBrowserPolicy?.assertNonSideEffectDispatchAllowed?.(
          activeTask,
          actionType,
          params,
          page,
          context,
        )
      }
      const result = await this.executeVisibleBrowserAction(
        actionType,
        params,
        page,
        tabId,
        hasWorkspaceContext ? workspaceKey : undefined,
        activeTask && sideEffectCapability
          ? async () => {
              context?.abortSignal?.throwIfAborted()
              dispatchGuard =
                await this.articlePublishingBrowserPolicy?.assertSideEffectDispatchAllowed(
                  activeTask,
                  sideEffectCapability.sideEffectKey,
                  context,
                  page,
                  actionType,
                  params,
                )
              sideEffectConsumed = true
            }
          : undefined,
        () => {
          context?.abortSignal?.throwIfAborted()
          if (
            expectedTask &&
            this.browserTaskRuntime?.assertCanRunAction(expectedTask.tabId)?.id !== expectedTask.id
          )
            throw new Error('网页任务已变化，未执行过期操作')
          assertOwned()
          assertCurrent()
          dispatchGuard?.()
          initialDraftSave?.arm()
          publicationSubmit?.arm()
          imageUpload?.arm?.()
          if (actionType === 'closeTab' && actionLogId && expectedTask) {
            this.browserTaskRuntime!.beginAgentTabClose(actionLogId, String(params.tabId))
          }
          dispatched = true
        },
        trustedBodyHtml,
        grant ? acquire : undefined,
        grant?.signal,
        imageUpload?.frozenAsset,
        context?.abortSignal,
      )
      if (actionType !== 'closeTab' || targetId !== tabId) assertCurrent()
      if (switching && activeTask) {
        context?.abortSignal?.throwIfAborted()
        assertOwned()
        if (
          this.browserTaskRuntime?.assertCanRunAction(activeTask.tabId)?.id !== activeTask.id ||
          this.browserTaskRuntime.getActiveTaskForConversation(
            context!.conversationId!,
            context?.workspaceKey,
          )?.id !== activeTask.id
        )
          throw new Error('任务已变化，未切换网页')
        this.ensureAgentBrowserTask(targetId, toolName, context, activeTask.id)
        this.browserTaskRuntime.finishTask(activeTask.id)
      }
      await initialDraftSave?.finish(true)
      await imageUpload?.finish()
      await publicationSubmit?.finish()
      if (activeTask?.correlation?.accountId) {
        await this.articlePublishingBrowserPolicy?.completeMutation?.(
          activeTask,
          actionType,
          page,
          context,
          sideEffectCapability?.sideEffectKey,
          typeof params.selector === 'string' ? params.selector : undefined,
        )
      }
      if (!switching && !(actionType === 'closeTab' && targetId === tabId)) assertCurrent()
      if (actionLogId) {
        this.browserTaskRuntime!.succeedActionLog(actionLogId)
      }
      if (activeTask && BROWSER_REOBSERVATION_ACTIONS.has(actionType)) {
        this.browserTaskRuntime?.markReobserved(activeTask.id)
      }
      if (activeTask?.correlation?.accountId) {
        await this.assertAccountOrigin(activeTask, tabId, actionType, context, 'after')
      }
      if (toolName === 'browser_new_tab' && tabId)
        return { tabId, url: redactBrowserActionUrl(this.browserManager!.getCurrentURL(tabId)) }
      return activeTask?.correlation ? this.sanitizePageActionResult(result) : result
    } catch (error) {
      const knownUploadFailure = isDefinitelyRejectedUploadError(error)
      // A click can throw after the server accepted the save. Preserve its exact ID even on
      // cancellation, but never navigate, advance progress or dispatch another save from catch.
      if (dispatched && publicationSubmit)
        await publicationSubmit.finish(false).catch(() => undefined)
      if (dispatched && initialDraftSave)
        await initialDraftSave.finish(false).catch(() => undefined)
      if (activeTask)
        await this.articlePublishingBrowserPolicy
          ?.recordActionFailure?.(
            activeTask,
            actionType,
            params,
            error instanceof Error ? error.message : String(error),
            dispatched && !knownUploadFailure,
            context,
          )
          .catch(() => undefined)
      if (activeTask && sideEffectCapability && sideEffectConsumed) {
        await this.articlePublishingBrowserPolicy
          ?.observeSideEffect(
            activeTask,
            sideEffectCapability.sideEffectKey,
            dispatched && !knownUploadFailure ? 'result-unknown' : 'rejected',
            context,
          )
          .catch(() => undefined)
      }
      if (actionLogId) {
        this.browserTaskRuntime!.failActionLog(actionLogId, {
          reason: classifyBrowserError(error),
          errorMessage: error instanceof Error ? error.message : String(error),
        })
      }
      if (!scoped && activeTask && error instanceof BrowserAutomationUnavailableError) {
        this.browserTaskRuntime?.failTask(activeTask.id, {
          reason: 'automation_unavailable',
          errorMessage: error.message,
        })
      } else if (
        activeTask &&
        dispatched &&
        !this.isReadOnlyTool(toolName) &&
        (scoped
          ? Boolean(
              grant &&
              (!grant.isCurrent() ||
                error instanceof BrowserAutomationUnavailableError ||
                (scopedPage &&
                  !this.playwrightBridge.isCurrentView(grant.tabId, scopedPage, grant.signal))),
            )
          : (this.playwrightBridge.isConnectionLoss?.(error, dispatchedGeneration) ?? false))
      ) {
        const message = '浏览器动作派发后自动化连接中断，结果未知；请重新截图确认页面状态'
        this.browserTaskRuntime?.markActionResultUnknown(activeTask.id, message)
        throw new BrowserActionResultUnknownError(message)
      }
      throw error
    } finally {
      initialDraftSave?.dispose()
      await publicationSubmit?.dispose()
      imageUpload?.dispose?.()
    }
  }

  private assertPageActionScope(
    task: BrowserTaskRun,
    actionType: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): boolean {
    if (!task.correlation) throw new Error('缺少网页任务来源')
    const registered = Boolean(task.correlation.accountId)
    const actualProfileId = this.browserManager?.getViewProfileId(task.tabId) ?? null
    if (actualProfileId !== task.correlation.profileId) {
      throw new Error('网页任务的登录环境绑定已失效，已拒绝继续操作')
    }
    const articleFrameFill =
      registered &&
      actionType === 'frameExecute' &&
      params.frameAction === 'fill' &&
      Boolean(context?.articlePublishingPolicy)
    if (
      (UNSAFE_PAGE_ACTIONS.has(actionType) && !articleFrameFill) ||
      (registered && ACCOUNT_ONLY_RESTRICTIONS.has(actionType))
    ) {
      throw new Error(`网页任务不开放 ${actionType}，以避免泄露登录态或绕过可见操作`)
    }
    if (actionType === 'extract' && !String(params.selector ?? '').trim()) {
      throw new Error('网页任务提取页面时必须指定可见内容选择器，不能返回整页 HTML')
    }
    if (actionType === 'frameContent' && !String(params.selector ?? '').trim()) {
      throw new Error('网页任务提取 iframe 时必须指定可见内容选择器，不能返回整页 HTML')
    }
    return articleFrameFill
  }

  private async assertPageActionAllowed(
    task: BrowserTaskRun,
    actionType: string,
    params: Record<string, unknown>,
    page: ReturnType<PlaywrightBridge['getPage']>,
    context?: ToolExecutionContext,
  ): Promise<{ sideEffectKey: string; consumeAtDispatch?: true } | null> {
    if (!task.correlation) return null
    const registered = Boolean(task.correlation.accountId)
    const articleFrameFill = this.assertPageActionScope(task, actionType, params, context)
    if (actionType === 'inputValue' || actionType === 'fill') {
      await this.assertPageFieldSafe(actionType, params, page, task, context)
    }
    if (registered && actionType === 'navigate') {
      const url = String(params.url ?? '')
      if (!this.isAllowedAccountUrl(task, url, context)) {
        await this.pauseForTakeover(
          task,
          context,
          `目标网址超出当前任务允许的网站范围（origin=${safeUrlOrigin(url)}）`,
          actionType,
        )
        throw new Error('目标网址超出登记账号边界，任务已暂停，请人工确认后接管')
      }
    }
    const articleDecision =
      registered &&
      (await this.articlePublishingBrowserPolicy?.classifyAction(
        task,
        actionType,
        params,
        page,
        context,
      ))
    if (articleDecision) {
      if (articleDecision.kind === 'runtime-error') {
        throw new Error(articleDecision.reason)
      }
      if (articleDecision.kind === 'handoff') {
        await this.pauseForTakeover(task, context, articleDecision.reason, actionType)
        throw new Error(`${articleDecision.reason}；任务已暂停，请由用户在可见页面完成后交还`)
      }
      if (articleDecision.kind === 'unknown') {
        throw new Error(`${articleDecision.reason}；这是内部适配器或执行状态问题，未转人工`)
      }
      return articleDecision.kind === 'allow-once' ? articleDecision : null
    }
    if (articleFrameFill) {
      throw new Error('正文 iframe 操作没有取得当前文章任务的精确授权')
    }
    if (actionType === 'handleDialog' && params.action === 'accept') {
      await this.pauseForTakeover(task, context, '网页确认对话框需要人工处理', actionType)
      throw new Error('网页确认对话框需要人工接管，任务已暂停')
    }
    const sensitiveReason = await this.getGenericSensitiveActionReason(actionType, params, page)
    if (sensitiveReason) {
      await this.pauseForTakeover(task, context, sensitiveReason, actionType)
      throw new Error(`${sensitiveReason}；任务已暂停，请由用户在可见页面完成后交还`)
    }
    return null
  }

  private async assertLocalFileAccess(
    actionType: string,
    params: Record<string, unknown>,
    context: ToolExecutionContext | undefined,
  ): Promise<void> {
    if (actionType !== 'uploadFile' && actionType !== 'saveDownload') return
    if (!this.fileService) throw new Error('本地文件授权服务不可用，已拒绝浏览器文件操作')
    const paths: readonly unknown[] =
      actionType === 'saveDownload'
        ? [params.path]
        : Array.isArray(params.paths)
          ? params.paths
          : []
    const trustedWorkspace = localFileWorkspace(context, paths)
    if (!trustedWorkspace) {
      throw new Error(
        '浏览器文件操作仅允许使用本次 Run 启动时固定的本地工作空间；完全访问的全局会话须提供本机绝对路径',
      )
    }
    const access = {
      trustedWorkspace,
      ownerDeskFiles: context?.ownerDeskFiles,
    }
    await this.fileService.withAccess(access, async () => {
      if (actionType === 'uploadFile') {
        if (!Array.isArray(params.paths) || params.paths.length === 0) {
          throw new Error('上传材料必须提供至少一个文件路径')
        }
        for (const value of params.paths) {
          if (typeof value !== 'string') throw new Error('上传材料路径必须是字符串')
          await this.fileService!.assertReadableFile(value)
        }
        return
      }
      if (typeof params.path !== 'string') throw new Error('保存下载必须提供目标路径')
      await this.fileService!.assertWritableTarget(params.path)
    })
  }

  private async assertPageFieldSafe(
    actionType: string,
    params: Record<string, unknown>,
    page: ReturnType<PlaywrightBridge['getPage']>,
    task: BrowserTaskRun,
    context?: ToolExecutionContext,
  ): Promise<void> {
    if (!page) throw new Error('可视浏览器页面尚未就绪')
    const selector = String(params.selector ?? '')
    // Wait for the actual target across a native navigation. A stale JS context
    // cannot prove that a field is safe, nor that the user must provide credentials.
    const sensitive = await page
      .locator(selector)
      .evaluate(
        (target) => {
          if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) {
            return false
          }
          const signature = [
            target.getAttribute('type'),
            target.getAttribute('name'),
            target.getAttribute('id'),
            target.getAttribute('autocomplete'),
            target.getAttribute('aria-label'),
          ]
            .filter(Boolean)
            .join(' ')
          return /password|passwd|pwd|token|secret|cookie|authorization|api[-_ ]?key|otp|one-time|验证码/i.test(
            signature,
          )
        },
        undefined,
        { timeout: 5000 },
      )
      .catch(() => {
        throw new Error('未能核验输入框，未读取或填写，请重新观察页面后重试')
      })
    if (sensitive) {
      if (actionType === 'fill')
        await this.pauseForTakeover(task, context, '登录或验证字段需要人工填写', actionType)
      throw new Error(
        `网页任务不能${actionType === 'fill' ? '填写' : '读取'}密码、Token、验证码或其他秘密字段`,
      )
    }
  }

  private listWorkspaceTabs(workspaceKey?: string | null) {
    const tabs =
      workspaceKey === undefined
        ? this.browserManager?.listViews()
        : this.browserManager?.listViewsForWorkspace(workspaceKey)
    return (tabs ?? []).map((tab) => ({ ...tab, url: redactBrowserActionUrl(tab.url) }))
  }

  private sanitizePageActionResult(result: unknown): unknown {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return result
    const sanitized: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(result)) {
      if (/password|passwd|pwd|token|secret|cookie|authorization|api[-_]?key/i.test(key)) {
        sanitized[key] = '[redacted]'
      } else if ((key === 'url' || key.endsWith('Url')) && typeof value === 'string') {
        sanitized[key] = redactBrowserActionUrl(value)
      } else {
        sanitized[key] = value
      }
    }
    return sanitized
  }

  private isAllowedAccountUrl(
    task: BrowserTaskRun,
    rawUrl: string,
    context?: ToolExecutionContext,
  ): boolean {
    const scope = task.correlation
    if (!scope) return false
    return allowsAccountNavigation(
      interactiveBrowserWorkspace(context) ? scope : { allowedOrigins: scope.allowedOrigins },
      rawUrl,
    )
  }

  private async assertAccountOrigin(
    task: BrowserTaskRun,
    tabId: string | null,
    actionType: string,
    context: ToolExecutionContext | undefined,
    phase: 'before' | 'after',
  ): Promise<void> {
    if (!tabId || actionType === 'goBack' || actionType === 'goForward') return
    const currentUrl = this.browserManager?.getCurrentURL(tabId) ?? ''
    // A blank child has no origin yet. The navigate guard checks its destination before dispatch.
    if (phase === 'before' && actionType === 'navigate' && currentUrl === 'about:blank') return
    if (!currentUrl || this.isAllowedAccountUrl(task, currentUrl, context)) return
    await this.pauseForTakeover(
      task,
      context,
      `页面在动作${phase === 'before' ? '前' : '后'}超出当前任务允许的网站范围（origin=${safeUrlOrigin(currentUrl)}）`,
      actionType,
    )
    throw new Error('页面已跳转到登记账号边界之外，任务已暂停，请人工确认')
  }

  private async pauseForTakeover(
    task: BrowserTaskRun,
    context: ToolExecutionContext | undefined,
    reason: string,
    actionType: string,
  ): Promise<void> {
    this.browserTaskRuntime?.pauseForTakeover(task.id, reason)
    console.warn(
      task.correlation?.affairId
        ? '[ArticlePublishing] 浏览器动作转人工'
        : '[BrowserTask] 浏览器动作转人工',
      {
        affairId: task.correlation?.affairId ?? null,
        attemptId: task.correlation?.affairAttemptId ?? null,
        browserTaskId: task.id,
        actionType,
        reason,
      },
    )
    await this.articlePublishingBrowserPolicy?.recordHandoff(task, context, reason)
  }

  private async getGenericSensitiveActionReason(
    actionType: string,
    params: Record<string, unknown>,
    page: ReturnType<PlaywrightBridge['getPage']>,
  ): Promise<string | null> {
    if (!page || !['click', 'press', 'pressKey'].includes(actionType)) return null
    if (await isJuejinSettingsEntry(page, actionType, params.selector)) return null
    if (await isZhihuCreatorEntry(page, actionType, params.selector)) return null
    // The closed-shadow host has no text; its native final click requires article authorization.
    if (actionType === 'click' && params.selector === XIAOHONGSHU_PUBLISH_SELECTOR)
      return '小红书最终发布需要文章发布事务的精确授权'
    if ((actionType === 'press' || actionType === 'pressKey') && params.key !== 'Enter') return null
    const unknown = { sensitive: true, label: '无法识别的提交控件' }
    const result = await (async () => {
      // Use the same selector engine as dispatch. Native querySelector rejects
      // observed Playwright text selectors, incorrectly handing safe navigation off.
      const selector = actionType === 'pressKey' ? ':focus' : String(params.selector ?? '')
      if (!selector.trim()) return unknown
      const locator = page.locator(selector)
      const count = await locator.count()
      if (count !== 1) return { sensitive: false, label: '', selectorMismatch: count }
      return locator.evaluate((element, action) => {
        const target = element.closest('button, input, a, [role="button"]') ?? element
        const label = String(
          target.getAttribute('value') ||
            target.getAttribute('aria-label') ||
            target.textContent ||
            '',
        ).trim()
        const lower = label.toLowerCase()
        if (/草稿|暂存|save\s+draft|draft/.test(lower)) return { sensitive: false, label }
        // The associated form can live elsewhere in the document (the form attribute).
        const control = target as HTMLInputElement | HTMLButtonElement
        const form = control.form ?? target.closest('form')
        const explicitType = (target.getAttribute('type') || '').toLowerCase()
        const type = (control.type || explicitType).toLowerCase()
        // A plain button reports type=submit even when it has no associated form.
        const submitsForm =
          /^(?:submit|image)$/.test(explicitType) || (!!form && /^(?:submit|image)$/.test(type))
        const method = target.getAttribute('formmethod') || form?.getAttribute('method') || 'get'
        // "Search articles" is a query only when clicked in a non-POST form. Compound
        // labels such as "search and transfer" keep the normal submit check.
        const querySubmit =
          action === 'click' &&
          method.toLowerCase() === 'get' &&
          /^(?:(?:搜索|查找|筛选|查询)[^并后且及和与,，+&]*|(?:search|filter)(?!.*\band\b)(?:\s+[a-z]+){1,2})$/i.test(
            label,
          )
        const search =
          type === 'search' ||
          target.getAttribute('role') === 'searchbox' ||
          /^(?:search|filter|搜索|查找|筛选|查询)$/i.test(label) ||
          querySubmit ||
          !!target.closest('form[role="search"], search')
        // Labels of search inputs may contain arbitrary query text. A button inside a
        // search form can still perform a final action, so inspect its own label.
        // A navigation label is not trusted on a submit control or a final-action URL.
        const destination =
          target.getAttribute('href') ||
          ((submitsForm || action === 'pressKey') &&
            (target.getAttribute('formaction') || form?.getAttribute('action'))) ||
          ''
        const finalHref =
          /(?:^|\/)(?:submit|publish|pay|delete|authorize|confirm)(?:\/\d+)?\/?(?:[?#]|$)/i.test(
            destination,
          )
        const navigation =
          !submitsForm &&
          !finalHref &&
          /^(?:(?:查看|浏览)?(?:提交|发布|支付|付款|授权)|(?:查看|浏览)删除)(?:记录|历史|时间|方式)$/.test(
            label,
          )
        const finalAction =
          /提交|发布|确认|支付|付款|删除|注销|签署|授权|同意|\b(?:submit|publish|confirm|pay|payment|delete|sign|authorize|approve)\b/i.test(
            lower,
          )
        const inputSearch =
          search && (type === 'search' || target.getAttribute('role') === 'searchbox')
        return {
          sensitive:
            (!inputSearch && !navigation && finalAction) ||
            (finalHref && (querySubmit || submitsForm || action === 'pressKey')) ||
            (!search && (submitsForm || action === 'pressKey')),
          label,
        }
      }, actionType)
    })().catch(() => unknown)
    // No unique target means no dispatch is allowed. Let the Agent observe and
    // correct its selector; this is not evidence of a final action requiring takeover.
    if ('selectorMismatch' in result)
      throw new Error(
        `点击或按键目标匹配 ${result.selectorMismatch} 个元素，未执行动作；请重新读取页面并使用唯一控件选择器`,
      )
    return result.sensitive
      ? `检测到敏感最终动作${result.label ? `（${result.label}）` : ''}`
      : null
  }

  private async resolveTargetTab(
    actionType: string,
    context?: ToolExecutionContext,
    deferFirstNavigation = false,
  ): Promise<{
    tabId: string | null
    workspaceKey: string | null
    hasWorkspaceContext: boolean
  }> {
    const hasWorkspaceContext = context?.workspaceKey !== undefined
    const workspaceKey = context?.workspaceKey ?? null
    const task = context?.conversationId
      ? this.browserTaskRuntime?.getActiveTaskForConversation(
          context.conversationId,
          context?.workspaceKey,
        )
      : null

    if (task) {
      if (
        context?.agentRunId &&
        (this.playwrightBridge.onDemand || task.correlation?.agentRunId) &&
        context.agentRunId !== task.correlation?.agentRunId
      )
        throw new Error('浏览器任务已交给新一轮会话，已拒绝过期操作')
      if (hasWorkspaceContext && task.correlation?.workspaceKey !== workspaceKey) {
        throw new Error('浏览器任务与会话项目不一致，已拒绝跨项目操作')
      }
      const actualWorkspaceKey = this.browserManager?.getViewWorkspaceKey?.(task.tabId)
      if (hasWorkspaceContext && actualWorkspaceKey !== workspaceKey) {
        // A fresh tab needs no access to the unloaded page. Keep all task replacement
        // checks in execute(), including policy, cancellation and the post-open identity check.
        if (
          actionType === 'newTab' &&
          actualWorkspaceKey === undefined &&
          context?.agentRunId &&
          context.agentRunId === task.correlation?.agentRunId &&
          !task.correlation.accountId &&
          !task.correlation.profileId &&
          this.browserManager?.isUnloadedWorkspaceTab?.(task.tabId, workspaceKey)
        ) {
          return { tabId: null, workspaceKey, hasWorkspaceContext }
        }
        throw new Error('浏览器任务绑定已失效，已拒绝切换到其他项目页面')
      }
      return { tabId: task.tabId, workspaceKey, hasWorkspaceContext }
    }

    // 已挂载的页面在 AgentBridge 准备 Run 时就会有 BrowserTask。
    // 未绑定的会话不能把前台页或碰巧唯一的后台页当作操作目标。
    if (context?.conversationId && this.browserTaskRuntime) {
      const previous = context.agentRunId
        ? this.browserTaskRuntime.getTaskForAgentRun?.(
            context.conversationId,
            context.agentRunId,
            context.workspaceKey,
          )
        : null
      if (previous?.status === 'cancelled' || previous?.status === 'failed')
        throw new Error('本轮浏览器任务已中断，未切换到其他网页，请重新发起任务')
      if (!hasWorkspaceContext) throw new Error('网页任务缺少工作空间上下文')
      const tabId =
        actionType === 'navigate' && !deferFirstNavigation
          ? ((await this.browserManager?.openWorkspaceTab(
              workspaceKey,
              'about:blank',
              context.abortSignal,
            )) ?? null)
          : null
      return { tabId, workspaceKey, hasWorkspaceContext }
    }

    const existingTabId = hasWorkspaceContext
      ? (this.browserManager?.getViewIdForWorkspace?.(workspaceKey) ?? null)
      : (this.browserManager?.getActiveViewId() ?? this.playwrightBridge.getActiveTabId())
    if (existingTabId || !shouldCreateBrowserViewForAction(actionType)) {
      return { tabId: existingTabId, workspaceKey, hasWorkspaceContext }
    }

    const tabId = hasWorkspaceContext
      ? ((await this.browserManager?.openWorkspaceTab(
          workspaceKey,
          'about:blank',
          context?.abortSignal,
        )) ?? null)
      : ((await this.browserManager?.waitForActiveView?.()) ??
        this.browserManager?.getActiveViewId() ??
        this.playwrightBridge.getActiveTabId())
    return { tabId, workspaceKey, hasWorkspaceContext }
  }

  /** Only routing uses the inherited origin. Action guards always inspect the actual URL. */
  private siteSourceUrl(tabId: string): string {
    const current = this.browserManager?.getCurrentURL(tabId) ?? ''
    return current === 'about:blank'
      ? (this.browserManager?.getAgentBlankSourceOrigin?.(tabId) ?? current)
      : current
  }

  private needsIndependentSite(task: BrowserTaskRun, destination: string): boolean {
    const from = this.siteSourceUrl(task.tabId)
    if (from === 'about:blank') return task.correlation?.allowedSiteKey !== destination
    const source = browserSiteKey(from)
    return Boolean(source && source !== destination)
  }

  private async openSiteTask(
    workspace: NonNullable<ReturnType<typeof interactiveBrowserWorkspace>>,
    url: string,
    toolName: string,
    context: ToolExecutionContext,
    previous: BrowserTaskRun | null | undefined,
    blankDraftId?: string,
  ): Promise<BrowserTaskRun> {
    const manager = this.browserManager
    const tasks = this.browserTaskRuntime
    const service = this.webResourceService
    const { workspaceKey, rootPath } = workspace
    if (!manager || !tasks || !service || !this.resolveWorkspaceId)
      throw new Error('网站账号服务不可用，未打开网页')
    const destination = browserSiteKey(url)
    const sourceAccount = previous && manager.getViewAccountId(previous.tabId)
    const assertCurrent = () => {
      context.abortSignal?.throwIfAborted()
      if (manager.getHostWorkspaceKey() === undefined) throw browserWorkspaceError('unavailable')
      const task = tasks.getActiveTaskForConversation(
        context.conversationId!,
        context?.workspaceKey,
      )
      if (
        task?.id !== previous?.id ||
        (task &&
          (task.status !== 'running' ||
            task.reobservationRequired ||
            task.correlation?.affairId ||
            task.correlation?.agentRunId !== context.agentRunId ||
            task.correlation?.accountId !== previous?.correlation?.accountId ||
            manager.getViewAccountId(task.tabId) !== sourceAccount ||
            (task.correlation?.accountId && task.correlation.accountId !== sourceAccount) ||
            manager.getViewWorkspaceKey(task.tabId) !== workspaceKey ||
            manager.getViewProfileId(task.tabId) !== task.correlation?.profileId))
      )
        throw new Error('浏览器任务或来源页登录环境已变化，未打开网页')
      if (
        task &&
        blankDraftId &&
        manager.getAgentBlankDraftId(task.tabId, task.id) !== blankDraftId
      )
        throw new Error('来源空白页已变化，未打开网页')
      if (task && !blankDraftId && (!destination || !this.needsIndependentSite(task, destination)))
        throw new Error('来源网页的站点已变化，未打开网页')
    }
    assertCurrent()
    const workspaceId = await this.resolveWorkspaceId(rootPath)
    if (!workspaceId) throw new Error('当前项目无法解析网站登录环境')
    const binding = await resolveAgentSiteLogin(
      service,
      manager,
      workspaceKey,
      workspaceId,
      url,
      blankDraftId,
      assertCurrent,
      (waiting) =>
        manager.reportAccountWait?.({
          workspaceKey,
          conversationId: context.conversationId!,
          agentRunId: context.agentRunId!,
          waiting,
        }),
      context.sessionEndSignal ?? context.abortSignal,
    )
    const unassigned = !url || url === 'about:blank'
    let tabId: string
    try {
      assertCurrent()
      if (
        previous &&
        blankDraftId &&
        binding.draftId === blankDraftId &&
        binding.profileId === previous.correlation?.profileId
      )
        return previous
      if (previous && !blankDraftId && previous.correlation?.profileId === binding.profileId)
        throw new Error('跨站新页不能沿用来源网页的登录环境')
      if (binding.accountId) tasks.assertAccountAvailable(binding.accountId)
      tabId = await manager.openWorkspaceTab(
        workspaceKey,
        'about:blank',
        context.abortSignal,
        binding,
        unassigned,
      )
    } catch (error) {
      // Site drafts may be shared. Only reclaim a fresh, never-adopted blank.
      if (unassigned && binding.draftId && !manager.hasProfileView(binding.profileId))
        await service.cancelDraft(workspaceId, binding.draftId, binding.profileId, (id) =>
          manager.clearProfileData(id),
        )
      throw error
    }
    let opened: BrowserTaskRun
    try {
      assertCurrent()
      if (
        manager.getViewWorkspaceKey(tabId) !== workspaceKey ||
        manager.getViewProfileId(tabId) !== binding.profileId ||
        manager.getViewAccountId(tabId) !== (binding.accountId ?? null) ||
        manager.getCurrentURL(tabId) !== 'about:blank'
      )
        throw new Error('新标签登录环境或网址已变化，未执行导航')
      if (binding.accountId) tasks.assertAccountAvailable(binding.accountId)
      const task = this.ensureAgentBrowserTask(
        tabId,
        toolName,
        context,
        previous?.id,
        binding.accountId,
        Boolean(previous && !blankDraftId),
      )
      if (!task) throw new Error('新标签未绑定任务')
      opened = task
      if (unassigned) {
        const log = tasks.startActionLog({
          taskRunId: task.id,
          tabId,
          action: 'newTab',
          paramsSummary: 'about:blank',
        })
        tasks.succeedActionLog(log.id)
      }
    } catch (error) {
      if (manager.getCurrentURL(tabId) === 'about:blank' && !tasks.getActiveTaskForTab(tabId))
        await manager.closeAgentView(tabId).catch(() => undefined)
      throw error
    }
    if (previous) tasks.finishTask(previous.id)
    if (previous && blankDraftId) {
      const profileId = previous.correlation?.profileId
      if (
        profileId &&
        manager.getAgentBlankDraftId(previous.tabId, previous.id) === blankDraftId &&
        manager.getDraftAdoptionProfileId(previous.tabId, workspaceKey) === profileId
      ) {
        await manager.closeAgentView(previous.tabId)
        await service.cancelDraft(workspaceId, blankDraftId, profileId, (id) =>
          manager.clearProfileData(id),
        )
      }
    }
    return opened
  }

  /** Only derive from this run's pinned page. Never look up a user's foreground tab by URL. */
  private resolveNewTabSource(
    previous: BrowserTaskRun | null | undefined,
    url: string,
    context?: ToolExecutionContext,
  ) {
    const c = previous?.correlation
    const manager = this.browserManager
    if (
      !manager ||
      !previous ||
      !c?.profileId ||
      !context?.agentRunId ||
      interactiveBrowserWorkspace(context)?.workspaceKey !== c.workspaceKey ||
      c.agentRunId !== context.agentRunId
    )
      return
    const sourceTabId = previous.tabId
    const from = this.siteSourceUrl(sourceTabId)
    const site = browserSiteKey(from)
    const blank = !url || url === 'about:blank'
    if (!blank && (!site || browserSiteKey(url) !== site)) return
    const profileId = c.profileId
    const accountId = manager.getViewAccountId(sourceTabId) ?? undefined
    if (
      manager.getViewWorkspaceKey(sourceTabId) !== c.workspaceKey ||
      manager.getViewProfileId(sourceTabId) !== profileId ||
      !this.webResourceService ||
      (c.accountId && c.accountId !== accountId) ||
      (this.webResourceService.resolveAccountIdByProfile(profileId) ?? undefined) !== accountId
    )
      throw new Error('来源网页登录环境已变化，无法派生新页')
    if (accountId) {
      const launch = this.webResourceService.resolveLaunch(accountId)
      if (!launch.success || launch.data.browserProfileId !== profileId)
        throw new Error('来源账号已归档或登录环境失效')
      const scope = accountNavigationScope(launch.data.entryUrl, true)
      const allowed = (value: string) =>
        allowsAccountNavigation(scope, value) &&
        (!c.allowedOrigins || allowsAccountNavigation(c, value))
      if (!site || !allowed(from) || (!blank && !allowed(url)))
        throw new Error('新页或来源网页超出登记账号边界')
      // A mounted account can open a child as the very first action. Acquire its lease before load.
      if (!c.accountId) this.ensureAgentBrowserTask(sourceTabId, 'browser_new_tab', context)
    }
    return { sourceTabId, profileId, accountId }
  }

  private ensureAgentBrowserTask(
    tabId: string,
    toolName: string,
    context?: ToolExecutionContext,
    replacingTaskId?: string,
    inheritedAccountId?: string,
    independentSite = false,
  ): BrowserTaskRun | undefined {
    const conversationId = context?.conversationId
    if (!conversationId || !this.browserTaskRuntime) return
    const current = this.browserTaskRuntime.getActiveTaskForConversation(
      conversationId,
      context?.workspaceKey,
    )
    const task = current?.id === replacingTaskId ? null : current
    if (task && task.tabId !== tabId) throw new Error('操作目标已切换，请重新读取当前页面')
    if (task?.correlation?.accountId) return task
    const profileId = this.browserManager?.getViewProfileId(tabId) ?? null
    if (
      task &&
      task.correlation?.profileId !== undefined &&
      task.correlation.profileId !== profileId
    )
      throw new Error('浏览器任务登录环境已变化，请重新关联页面')
    if (profileId && this.webResourceService === null) {
      throw new Error('网站与账号服务不可用，无法验证当前隔离登录环境，已拒绝 Agent 操作')
    }
    // 用户关联的页面可以直接操作。保存前后沿用同一个任务，账号归属只由主进程核实。
    const accountId = this.browserManager?.getViewAccountId?.(tabId)
    const registered = this.webResourceService?.resolveAccountIdByProfile(profileId)
    let accountBinding
    if (accountId || registered || inheritedAccountId) {
      if (!accountId || accountId !== registered || (!task && accountId !== inheritedAccountId))
        throw new Error('账号归属与关联页面不一致，请重新关联页面或调用 web_account_open')
      const launch = this.webResourceService?.resolveLaunch(accountId)
      if (!launch?.success || launch.data.browserProfileId !== profileId)
        throw new Error('关联网页账号已归档或登录环境失效')
      accountBinding = {
        accountId,
        profileId,
        ...accountNavigationScope(
          launch.data.entryUrl,
          !task?.correlation?.affairId && Boolean(interactiveBrowserWorkspace(context)),
        ),
      }
      if (task) return this.browserTaskRuntime.updateCorrelation(task.id, accountBinding)
    }
    if (task) return task

    const identity = this.playwrightBridge.onDemand
      ? this.browserManager?.getViewRuntimeIdentity(tabId)
      : null
    const started = this.browserTaskRuntime.startTask({
      tabId,
      ...(replacingTaskId && { sourceTaskId: replacingTaskId, independentSite }),
      goal: browserTaskGoal(context.agentGoal, `Agent 调用 ${toolName}`),
      correlation: {
        workspaceKey: context.workspaceKey ?? null,
        conversationId,
        agentRunId: context.agentRunId ?? null,
        agentSessionRef: current?.correlation?.agentSessionRef ?? null,
        profileId,
        ...accountBinding,
        ...(identity && {
          browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
          webContentsId: identity.webContentsId,
        }),
      },
    })
    this.browserManager?.onAgentTaskStarted?.(tabId, started.id)
    return started
  }

  private getPageForTab(tabId: string): ReturnType<PlaywrightBridge['getPage']> {
    const getPageById = this.playwrightBridge.getPageById
    return typeof getPageById === 'function'
      ? getPageById.call(this.playwrightBridge, tabId)
      : this.playwrightBridge.getPage()
  }

  private async syncVisibleTab(tabId: string, requirePlaywrightPage: boolean): Promise<void> {
    try {
      await this.playwrightBridge.switchToPage(tabId)
    } catch (error) {
      if (!requirePlaywrightPage || !this.browserManager) return
      await this.browserManager.ensurePlaywrightPage(tabId)
      await this.playwrightBridge.switchToPage(tabId).catch(() => {
        throw error
      })
    }
  }

  private async executeVisibleBrowserAction(
    actionType: string,
    params: Record<string, unknown>,
    page: ReturnType<PlaywrightBridge['getPage']>,
    tabId: string | null,
    workspaceKey?: string | null,
    beforeDispatch?: () => Promise<void>,
    onDispatch?: () => void,
    trustedBodyHtml?: string,
    reacquire?: () => Promise<void>,
    signal?: AbortSignal,
    frozenUploadAsset?: { sourcePath: string; size?: number; modifiedAt?: number },
    runSignal?: AbortSignal,
  ): Promise<unknown> {
    if (
      this.browserManager &&
      workspaceKey !== undefined &&
      (actionType === 'closeTab' || actionType === 'switchTab')
    ) {
      const targetTabId = String(params.tabId ?? '')
      if (!targetTabId || this.browserManager.getViewWorkspaceKey(targetTabId) !== workspaceKey) {
        throw new Error('目标浏览器 Tab 不属于任务项目，已拒绝跨项目操作')
      }
    }
    if (this.browserManager && actionType === 'listTabs') {
      return {
        tabs: this.listWorkspaceTabs(workspaceKey),
        activeTabId: workspaceKey === undefined ? this.browserManager.getActiveViewId() : tabId,
      }
    }

    if (this.browserManager && tabId) {
      if (this.playwrightBridge.onDemand && signal) {
        const target = String(params.tabId ?? '')
        if (actionType === 'switchTab') {
          onDispatch?.()
          return { activeTabId: target, url: this.browserManager.getCurrentURL(target) }
        }
        if (actionType === 'closeTab') {
          onDispatch?.()
          await this.browserManager.closeAgentView(target)
          return { closed: target }
        }
        if (actionType === 'waitForPopup') {
          onDispatch?.()
          return this.browserManager.waitForTaskPopup(tabId, signal, Number(params.timeout ?? 5000))
        }
      }
      switch (actionType) {
        case 'navigate': {
          const url = String(params.url ?? '')
          if (!url) throw new Error('必须提供目标 URL')
          await beforeDispatch?.()
          onDispatch?.()
          const state = await this.browserManager.navigate(tabId, url, {
            signal: signal ?? runSignal,
            timeoutMs: AGENT_NAVIGATION_TIMEOUT_MS,
          })
          await this.confirmAutomationBinding(tabId, true, reacquire)
          return {
            tabId,
            url: this.browserManager.getCurrentURL(tabId),
            title: this.browserManager.getTitle(tabId),
            ...(state === 'loading'
              ? { loading: true, note: '页面已打开，部分资源仍在加载，可直接读取或操作' }
              : {}),
          }
        }
        case 'goBack':
          await beforeDispatch?.()
          onDispatch?.()
          this.browserManager.goBack(tabId)
          await this.confirmAutomationBinding(tabId, true, reacquire)
          return {
            tabId,
            url: this.browserManager.getCurrentURL(tabId),
            title: this.browserManager.getTitle(tabId),
          }
        case 'goForward':
          await beforeDispatch?.()
          onDispatch?.()
          this.browserManager.goForward(tabId)
          await this.confirmAutomationBinding(tabId, true, reacquire)
          return {
            tabId,
            url: this.browserManager.getCurrentURL(tabId),
            title: this.browserManager.getTitle(tabId),
          }
        case 'reload':
          await beforeDispatch?.()
          onDispatch?.()
          this.browserManager.reload(tabId, params.ignoreCache === true)
          await this.confirmAutomationBinding(tabId, true, reacquire)
          return {
            tabId,
            url: this.browserManager.getCurrentURL(tabId),
            title: this.browserManager.getTitle(tabId),
          }
        case 'getTabInfo':
          return {
            tabId,
            url: this.browserManager.getCurrentURL(tabId),
            title: this.browserManager.getTitle(tabId),
            openedPageUrls: (this.browserManager.getAccountChildPageUrls?.(tabId) ?? [])
              .map(safeControlUrl)
              .filter(
                (url): url is string =>
                  typeof url === 'string' &&
                  (safeUrlOrigin(url) ===
                    safeUrlOrigin(this.browserManager!.getCurrentURL(tabId) ?? '') ||
                    (safeUrlOrigin(this.browserManager!.getCurrentURL(tabId) ?? '') ===
                      'https://www.zhihu.com' &&
                      url === 'https://zhuanlan.zhihu.com/write')),
              ),
          }
        default: {
          if (!page) {
            throw new Error('可视浏览器页面尚未就绪，请稍后自动重试')
          }
          this.assertPlaywrightMatchesVisibleTab(page, tabId)
        }
      }
    }

    if (!page) {
      throw new Error('可视浏览器页面尚未就绪，请稍后自动重试')
    }
    const releaseFrames =
      signal && tabId && ['click', 'hover', 'check', 'uncheck', 'dragDrop'].includes(actionType)
        ? this.browserManager?.keepActionFrames?.(tabId, signal)
        : undefined
    try {
      if (beforeDispatch && actionType === 'click' && typeof params.selector === 'string') {
        // Check actionability before recording a dispatch. A fixed footer outside
        // a narrow viewport must remain a rejected preparation, not an unknown send.
        // trial may scroll, but never clicks; the current permission is checked again below.
        await page.locator(params.selector).click({ trial: true, timeout: 5_000 })
      }
      await beforeDispatch?.()
      onDispatch?.()
      return await executePlaywrightAction(
        page,
        { ...params, type: actionType },
        this.playwrightBridge,
        onDispatch,
        trustedBodyHtml,
        frozenUploadAsset,
      )
    } finally {
      releaseFrames?.()
    }
  }

  private async confirmAutomationBinding(
    tabId: string,
    commandDispatched: boolean,
    reacquire?: () => Promise<void>,
  ): Promise<void> {
    try {
      if (reacquire) return await reacquire()
      await this.playwrightBridge.ensureConnected?.('native_navigation_postcheck')
      if (!this.browserManager) throw new Error('BrowserManager 不可用')
      await this.browserManager.ensurePlaywrightPage(tabId)
      await this.playwrightBridge.switchToPage(tabId)
      const page = this.getPageForTab(tabId)
      if (!page || page.isClosed()) throw new Error('目标 Tab 没有可用的 Playwright Page')
      // Electron can finish loadURL before CDP delivers the first non-blank frame commit.
      // Wait on the already claimed page. Never retry the navigation or select by URL.
      if (
        page.url?.() === 'about:blank' &&
        browserSiteKey(this.browserManager.getCurrentURL(tabId))
      ) {
        await page.waitForURL((url) => url.href !== 'about:blank', {
          waitUntil: 'commit',
          timeout: 8000,
        })
        if (page !== this.getPageForTab(tabId) || page.isClosed())
          throw new Error('首次导航时自动化页面已变化')
        this.assertPlaywrightMatchesVisibleTab(page, tabId)
      }
    } catch (error) {
      throw new BrowserAutomationUnavailableError(
        `可视页面动作已经派发，但自动化未能重新绑定: ${error instanceof Error ? error.message : String(error)}`,
        commandDispatched,
      )
    }
  }

  private isReadOnlyTool(toolName: string): boolean {
    return this.tools.find((tool) => tool.name === toolName)?.annotations.readOnlyHint === true
  }

  private assertPlaywrightMatchesVisibleTab(
    page: NonNullable<ReturnType<PlaywrightBridge['getPage']>>,
    tabId: string,
  ): void {
    if (!this.browserManager) return
    const visibleUrl = this.browserManager.getCurrentURL(tabId)
    const playwrightUrl = page.url()
    if (!visibleUrl || !playwrightUrl) return
    if (normalizeComparableUrl(visibleUrl) === normalizeComparableUrl(playwrightUrl)) return
    throw new Error(
      `浏览器自动化目标与可视页面不一致：可视页面=${visibleUrl}，工具页面=${playwrightUrl}。请刷新或重新打开浏览器 Tab 后重试。`,
    )
  }

  private async getV2exSubmissionConfirmationReason(
    actionType: string,
    params: Record<string, unknown>,
    page: ReturnType<PlaywrightBridge['getPage']>,
    tabId: string | null,
  ): Promise<string | null> {
    if (
      !page &&
      (!this.playwrightBridge.onDemand ||
        !['click', 'press', 'pressKey', 'mouseClick', 'evaluate'].includes(actionType))
    )
      return null
    const url = (tabId && this.browserManager?.getCurrentURL(tabId)) || page?.url() || ''
    if (!isV2exUrl(url)) return null
    if (!page) {
      if (!this.playwrightBridge.onDemand || !isV2exPublishingPath(safeUrlPath(url))) return null
      return ['click', 'mouseClick', 'evaluate'].includes(actionType) ||
        (['press', 'pressKey'].includes(actionType) && params.key === 'Enter')
        ? 'V2EX 发布页面操作需确认'
        : null
    }

    const path = safeUrlPath(url)
    if (actionType === 'evaluate' && isV2exPublishingPath(path)) {
      return 'V2EX 发布页面脚本执行（可能绕过可见提交控件）'
    }

    if (!['click', 'press', 'pressKey', 'mouseClick'].includes(actionType)) return null
    if ((actionType === 'press' || actionType === 'pressKey') && params.key !== 'Enter') return null

    const result = await page
      .evaluate(
        ({ action, selector, x, y }) => {
          let element: Element | null = null
          try {
            if (action === 'click' || action === 'press') {
              element = selector ? document.querySelector(selector) : null
            } else if (action === 'pressKey') {
              element = document.activeElement
            } else if (action === 'mouseClick') {
              element = document.elementFromPoint(Number(x), Number(y))
            }
          } catch {
            return { sensitive: false, label: '' }
          }

          const target = element?.closest('button, input, [role="button"]') ?? element
          const form = target?.closest('form')
          if (!target || !form) return { sensitive: false, label: '' }

          const text = String(
            target.getAttribute('value') ||
              target.getAttribute('aria-label') ||
              target.textContent ||
              '',
          ).trim()
          const lowerText = text.toLowerCase()
          const type = (target.getAttribute('type') || '').toLowerCase()
          const hasEditor = Boolean(form.querySelector('textarea, [contenteditable="true"]'))
          const publishingPath =
            /^\/new(?:\/|$)/.test(location.pathname) ||
            /^\/t\/\d+/.test(location.pathname) ||
            /^\/(?:edit|update)\//.test(location.pathname)
          const isPreview = /预览|preview/.test(lowerText)
          const isEnter = action === 'press' || action === 'pressKey'
          const isSubmitControl =
            type === 'submit' ||
            /创建主题|发布主题|发表|发布|提交回复|回复|保存修改|保存|post|submit|reply/.test(
              lowerText,
            )

          return {
            sensitive: publishingPath && hasEditor && !isPreview && (isEnter || isSubmitControl),
            label: text,
          }
        },
        {
          action: actionType,
          selector: String(params.selector ?? ''),
          x: Number(params.x ?? 0),
          y: Number(params.y ?? 0),
        },
      )
      .catch(() => ({ sensitive: false, label: '' }))

    if (!result.sensitive) return null
    return `V2EX 最终发布动作${result.label ? `（${result.label}）` : ''}`
  }
}

function requiresPlaywrightPage(actionType: string): boolean {
  return !['navigate', 'goBack', 'goForward', 'reload', 'getTabInfo', 'listTabs'].includes(
    actionType,
  )
}

function shouldCreateBrowserViewForAction(actionType: string): boolean {
  return actionType === 'navigate'
}

function normalizeComparableUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return url.replace(/\/$/, '')
  }
}

function isV2exUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase()
    return hostname === 'v2ex.com' || hostname.endsWith('.v2ex.com')
  } catch {
    return false
  }
}

function safeUrlPath(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return ''
  }
}

function safeUrlOrigin(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return 'invalid'
  }
}

function isV2exPublishingPath(path: string): boolean {
  return /^\/new(?:\/|$)/.test(path) || /^\/t\/\d+/.test(path) || /^\/(?:edit|update)\//.test(path)
}
