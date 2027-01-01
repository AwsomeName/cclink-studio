import type { AppSettings } from '@shared/ipc/settings'
import type { ModelProvider } from '@shared/model-connections'
import type { ConnectionServiceId } from './api-connections-settings'

export type SettingsSectionId =
  | 'diagnostics'
  | 'data-connections'
  | 'cclink'
  | 'codexhost'
  | 'studio-pairing'
  | 'web-accounts'
  | 'personal-wechat'
  | 'appearance'
  | 'updates'
  | 'components'
  | 'connections'
  | 'provider-keys'
  | 'agent-models'
  | 'search-service'
  | 'agent-capabilities'
  | 'compute-slots'
  | 'model-usage'
  | 'browser'
  | 'network'
  | 'editor'
  | 'git-backup'
  | 'cad'
  | 'shortcuts'
  | 'reminders'
  | 'voice-input'
  | 'about'
export interface SettingHit {
  key?: keyof AppSettings | 'externalMcp' | 'theme' | 'desktopAlias'
  focusHost?: boolean
  sectionId: SettingsSectionId
  label: string
  description: string
  keywords: string[]
  provider?: ModelProvider
  service?: ConnectionServiceId
}
const driveAliases = ['google drive', '云盘', '其他服务连接', '素材与云服务']
const SETTINGS_SEARCH_INDEX: SettingHit[] = [
  {
    sectionId: 'browser',
    key: 'browserSearchEngine',
    label: '地址栏搜索引擎',
    description: '工作台 › 浏览器',
    keywords: ['browserSearchEngine', '搜索引擎 Google 百度 Bing 默认搜索'],
  },
  {
    sectionId: 'editor',
    key: 'markdownAutoSave',
    label: 'Markdown 自动保存',
    description: '通用 › 编辑器 › 保存',
    keywords: ['markdownAutoSave', '自动保存 autosave'],
  },
  {
    sectionId: 'editor',
    key: 'editorFontSize',
    label: '编辑器字号',
    description: '通用 › 编辑器 › 排版与显示',
    keywords: ['editorFontSize', '字体大小 字号 font size'],
  },
  {
    sectionId: 'editor',
    key: 'editorFontFamily',
    label: '编辑器字体',
    description: '通用 › 编辑器 › 排版与显示',
    keywords: ['editorFontFamily', '字体 字体族 font family'],
  },
  {
    sectionId: 'editor',
    key: 'editorWordWrap',
    label: '自动换行',
    description: '通用 › 编辑器 › 排版与显示',
    keywords: ['editorWordWrap', '折行 wrap'],
  },
  {
    sectionId: 'editor',
    key: 'showHiddenFiles',
    label: '显示隐藏文件',
    description: '通用 › 编辑器 › 文件树',
    keywords: ['showHiddenFiles', '隐藏文件 hidden'],
  },
  {
    sectionId: 'appearance',
    key: 'theme',
    label: '主题',
    description: '通用 › 外观',
    keywords: ['theme', '外观 深色 浅色 跟随系统 配色 dark light theme'],
  },
  {
    sectionId: 'appearance',
    key: 'clockTimeZone',
    label: '时区',
    description: '通用 › 外观',
    keywords: ['clockTimeZone', '状态栏时间 时间戳 timezone'],
  },
  {
    sectionId: 'appearance',
    key: 'appZoomLevel',
    label: '应用缩放',
    description: '通用 › 外观',
    keywords: ['appZoomLevel', '界面大小 界面缩放 百分比 zoom'],
  },
  {
    sectionId: 'appearance',
    key: 'workbenchName',
    label: '工作台名称',
    description: '通用 › 外观 › 工作台个性化',
    keywords: ['workbenchName', '名称 工作台个性化 窗口标题 启动页 name'],
  },
  {
    sectionId: 'appearance',
    key: 'workbenchIconFile',
    label: '工作台图标',
    description: '通用 › 外观 › 工作台个性化',
    keywords: ['workbenchIconFile', '图标 应用图标 Dock icon'],
  },
  {
    sectionId: 'appearance',
    key: 'desktopAlias',
    label: '桌面替身',
    description: '通用 › 外观 › 工作台个性化',
    keywords: ['desktopAlias', '替身 桌面 快捷方式 alias'],
  },
  {
    sectionId: 'browser',
    key: 'defaultZoomMode',
    label: '默认缩放',
    description: '工作台 › 浏览器',
    keywords: ['defaultZoomMode', '网页大小 zoom'],
  },
  {
    sectionId: 'browser',
    key: 'browserNightMode',
    label: '网页夜览',
    description: '工作台 › 浏览器',
    keywords: ['browserNightMode', '夜间模式 深色 暗色 dark night mode'],
  },
  {
    sectionId: 'browser',
    key: 'browserAddressBarAutoHide',
    label: '自动隐藏地址栏',
    description: '工作台 › 浏览器',
    keywords: ['browserAddressBarAutoHide', '地址栏 自动隐藏'],
  },
  {
    sectionId: 'browser',
    key: 'defaultDeviceMode',
    label: '默认设备模式',
    description: '工作台 › 浏览器',
    keywords: ['defaultDeviceMode', '桌面 手机 device'],
  },
  {
    sectionId: 'browser',
    key: 'browserAutomationMode',
    label: '浏览器自动化',
    description: '工作台 › 浏览器',
    keywords: ['browserAutomationMode', 'playwright cdp'],
  },
  {
    sectionId: 'updates',
    key: 'updateTrack',
    label: '更新通道',
    description: '系统与应用 › 更新',
    keywords: ['updateTrack', '版本'],
  },
  {
    sectionId: 'cad',
    key: 'cadBackend',
    label: 'CAD 后端',
    description: '工作台 › 硬件与 CAD',
    keywords: ['cadBackend', 'CAD'],
  },
  {
    sectionId: 'cad',
    key: 'freecadPath',
    label: 'FreeCAD 路径',
    description: '工作台 › 硬件与 CAD',
    keywords: ['freecadPath', 'FreeCAD'],
  },
  {
    sectionId: 'cad',
    key: 'cadCacheEnabled',
    label: 'CAD 缓存',
    description: '工作台 › 硬件与 CAD',
    keywords: ['cadCacheEnabled', '缓存'],
  },
  {
    sectionId: 'cad',
    key: 'cadCacheLimitMb',
    label: 'CAD 缓存上限',
    description: '工作台 › 硬件与 CAD',
    keywords: ['cadCacheLimitMb', '缓存大小'],
  },
  {
    sectionId: 'agent-capabilities',
    key: 'externalMcp',
    label: '外部 MCP',
    description: 'Agent › Agent 行为与工具',
    keywords: ['externalMcp', 'MCP Server 服务 配置 工具'],
  },
  {
    sectionId: 'web-accounts',
    label: '网站与账号',
    description: '管理网站登录、业务主体与运营矩阵。',
    keywords: ['账号', '矩阵', '网站'],
  },
  {
    sectionId: 'data-connections',
    label: '数据源连接',
    description: '添加和测试只读连接，核对本机凭证。',
    keywords: ['数据源', 'Elasticsearch', '连接'],
  },
  {
    sectionId: 'personal-wechat',
    label: '个人微信',
    description: '管理本机微信连接、组件状态和读取权限。',
    keywords: ['微信', 'wechat', '好友', '群聊', '聊天记录', '收件箱'],
  },
  {
    sectionId: 'network',
    label: '网络与代理',
    description: '让内嵌浏览器、Agent、终端和 git 走指定代理或直连。',
    keywords: ['proxy', 'clash', 'network', 'vpn', '代理', '网络', '翻墙', '直连'],
  },
  {
    sectionId: 'compute-slots',
    label: '运行时额度',
    description:
      '查看本机 Codex、agy、Claude Code 与 CodexHost 的账号和额度用了多少；每台电脑上的每个 AI 是一个算力位。',
    keywords: [
      'quota',
      'rate limit',
      'agy',
      'codex',
      'claude',
      '额度',
      '算力',
      '算力位',
      '运行时',
      '订阅',
      '账号',
    ],
  },
  {
    sectionId: 'cclink',
    label: 'CCLink',
    description: '账号连接、生成配对码、允许访问本机、托管 Agent 和登录后自启。',
    keywords: [
      '手机',
      '添加 CCLink 主机',
      '远程设备',
      '配对码',
      '重启',
      '托管',
      '解绑',
      'agent',
      'cclink',
    ],
  },
  {
    sectionId: 'studio-pairing',
    label: '局域网目录共享',
    description: '使用六位数字码配对 Studio，管理共享目录和 AI 访问请求。',
    keywords: ['局域网目录共享', '六位码', '目录共享'],
  },
  {
    sectionId: 'codexhost',
    label: 'CodexHost',
    description:
      '管理 CodexHost 主机，识别本机、查看连接地址、重命名和检查连接。登录链接、允许访问本机和登录后自启。',
    keywords: [
      'codexhost',
      'remote',
      'host',
      'pair',
      '远程主机',
      '添加远程主机',
      '远程电脑',
      '添加电脑',
      '连接电脑',
      '远程连接',
      '接入',
      '一键接入',
      '本机 codexhost',
      '开启远程访问',
      '可信局域网',
      '官方加密中转',
      '复制登录链接',
      '本机',
      '远程',
      '主机',
      '电脑',
      '多机',
      '配对',
      '添加主机',
      '主机管理',
      '重命名主机',
      '主机改名',
      '查看 IP',
      'IP 地址',
      '检查连接',
      '更新连接',
      '移除主机',
      '添加机器',
      '登录链接',
      '远程工作空间',
      '远程访问这台电脑',
    ],
  },
  {
    sectionId: 'model-usage',
    label: '模型用量',
    description: '查看输入、输出、缓存、活跃度与调用明细，回填和导出本地统计。',
    keywords: ['usage', 'token', '用量', '统计', '消耗', '活跃', '费用'],
  },
  {
    sectionId: 'updates',
    label: '更新通道',
    description: '选择只接收正式版，或同时接收公开测试版。',
    keywords: ['update', 'release', 'beta', '更新', '测试版', '预发布'],
  },
  {
    sectionId: 'components',
    label: '安装 CodexHost',
    description: '在组件管理的外部工具中安装、修复或更新本机 CodexHost。',
    keywords: ['codexhost', '一键安装', '外部工具', '安装 codexhost'],
    focusHost: true,
  },
  {
    sectionId: 'components',
    label: '组件管理',
    description: '查看 Runtime、能力插件和内容包的安装与更新状态。',
    keywords: ['component', 'runtime', 'plugin', 'npm', 'wrangler', '组件', '插件', '版本', '更新'],
  },
  {
    sectionId: 'agent-models',
    label: 'Agent 与模型',
    description: '使用本机 Codex，配置 Claude Code 备选。',
    keywords: ['agent', 'claude', 'codex', 'acp', 'openai', 'model', 'api', '模型'],
  },
  {
    sectionId: 'agent-capabilities',
    label: '下一句建议',
    description: '在空输入框显示 Codex、Claude 或 agy 给出的下一句建议。',
    keywords: ['输入', '预测', '提示', '补全', 'suggestion', 'tab', 'enter', '回车'],
  },
  {
    sectionId: 'agent-capabilities',
    label: 'Agent 工具与 MCP',
    description: '管理内置工具、外部 MCP、运行状态和权限策略。',
    keywords: ['agent', 'tool', 'mcp', 'permission', '工具', '能力', '权限'],
  },
  {
    sectionId: 'connections',
    service: 'meshy',
    label: 'Meshy 3D 生成',
    description: '配置 Meshy API Key。',
    keywords: ['meshy', '3d', 'key', '模型生成'],
  },
  {
    sectionId: 'connections',
    service: 'jimeng',
    label: '即梦图像生成',
    description: '配置火山引擎 AK/SK。',
    keywords: ['jimeng', '即梦', 'image', '图片', '图像生成', '配图'],
  },
  {
    sectionId: 'connections',
    service: 'pexels',
    label: 'Pexels 素材搜索',
    description: '配置图片与视频素材搜索 Key。',
    keywords: ['pexels', '素材', '图片', '视频', 'key'],
  },
  {
    sectionId: 'connections',
    service: 'google-drive',
    label: 'Google Drive 云盘',
    description: '连接个人 Google Drive，核验全盘访问与容量。',
    keywords: [...driveAliases, 'oauth', 'colab'],
  },
  {
    sectionId: 'connections',
    service: 'cloudflare',
    label: 'Cloudflare 云服务',
    description: '配置账户 ID 和 API Token，管理项目可用连接。',
    keywords: ['cloudflare', '云服务', 'worker', 'pages', 'd1'],
  },
  {
    sectionId: 'git-backup',
    label: 'GitHub 账号与 Token',
    description: '在 Git 备份中保存并验证 GitHub 认证。',
    keywords: ['github', 'token', 'git', '账号', '备份'],
  },
  {
    sectionId: 'browser',
    label: '下载保存位置',
    description: '设置浏览器下载与图片保存的文件夹。',
    keywords: [
      'download',
      'save',
      'folder',
      'directory',
      'image',
      '下载',
      '保存',
      '目录',
      '文件夹',
      '图片',
      '另存为',
    ],
  },
  {
    sectionId: 'browser',
    label: 'Agent 接管网页',
    description: '选择按需接管或旧版 CDP，下次启动生效。',
    keywords: ['playwright', 'cdp', '浏览器', '自动化', '按需接管', '旧版'],
  },
  {
    sectionId: 'browser',
    label: '浏览器默认值',
    description: '配置新浏览器 Tab 的缩放和设备模式。',
    keywords: ['browser', 'zoom', 'device', '浏览器'],
  },
  {
    sectionId: 'editor',
    label: '编辑器',
    description: '配置编辑器字体、字号、自动换行、Markdown 自动保存和隐藏文件显示。',
    keywords: ['editor', 'markdown', 'file', '编辑器', '文件'],
  },
  {
    sectionId: 'reminders',
    label: '通知与提醒',
    description: '管理个人和项目提醒计划、Mac 通知偏好。',
    keywords: ['通知', '提醒', 'notification', 'reminder', '作息', '条件'],
  },
  {
    sectionId: 'voice-input',
    key: 'voiceBarMode',
    label: '浮动语音控制栏',
    description: '通用 › 语音 › 控制栏状态',
    keywords: ['voiceBarMode', '静音待命', '自动播报', '关闭语音'],
  },
  {
    sectionId: 'voice-input',
    key: 'voiceBarSize',
    label: '语音控制栏尺寸',
    description: '通用 › 语音',
    keywords: ['voiceBarSize', '紧凑', '宽松', '44px', '52px'],
  },
  {
    sectionId: 'voice-input',
    label: '语音输入',
    description: '选择麦克风并测试，设置没说话多久自动结束录音。',
    keywords: ['voice', 'mic', 'microphone', 'dictation', '语音', '麦克风', '听写', '录音'],
  },
  {
    sectionId: 'shortcuts',
    label: '快捷键',
    description: '查找命令、修改组合键或恢复默认键位。',
    keywords: ['shortcut', 'keybinding', 'command', '快捷键', '按键', '查找'],
  },
  {
    sectionId: 'cad',
    label: '硬件与 CAD',
    description: '启用 STEP/STP 结构件预览，配置本机 FreeCAD 和 CAD 转换缓存。',
    keywords: ['cad', 'freecad', 'step', 'stp', 'hardware', '结构件', '硬件', '预览'],
  },
  {
    sectionId: 'agent-models',
    service: 'opencode',
    label: '本机 OpenCode',
    description: '安装、更新并选择 OpenAI、Go 订阅或 DeepSeek。',
    keywords: ['opencode', 'openai', 'openai api key', 'acp', '一键安装', '推理强度'],
  },
  {
    sectionId: 'provider-keys',
    label: '服务商与密钥',
    provider: 'deepseek',
    description:
      'DeepSeek 密钥可用于内置 Claude Code、本机 OpenCode 和联网搜索；含本地凭证存储维护。',
    keywords: ['deepseek', '密钥', '服务商', 'key', 'api key 与连接', '凭证', '存储与高级管理'],
  },
  {
    sectionId: 'provider-keys',
    provider: 'opencode-go',
    label: 'OpenCode Go 订阅',
    description: '连接个人密钥并核对订阅用量。',
    keywords: ['go', '订阅', 'opencode'],
  },
  {
    sectionId: 'provider-keys',
    provider: 'openai',
    label: 'OpenAI 项目密钥',
    description: '管理 OpenCode 使用的项目 API Key。',
    keywords: ['openai', 'gpt', 'key'],
  },
  {
    sectionId: 'search-service',
    label: '联网搜索',
    description: '设置搜索服务、密钥、默认策略和并发上限。',
    keywords: ['搜索', 'deepseek', '网页', 'exa', 'tavily', '豆包', 'you.com', '并发'],
  },
  {
    sectionId: 'connections',
    label: '素材与云服务',
    service: 'meshy',
    description: '连接 Google Drive、Meshy、即梦、Pexels 与 Cloudflare。',
    keywords: ['credential', 'secret', 'token', 'key', '素材', '云服务', '其他服务连接'],
  },
  {
    sectionId: 'git-backup',
    label: 'Git 备份',
    description: '配置 GitHub 账号并手动备份当前项目。',
    keywords: ['git', 'github', 'backup', '备份', '仓库', 'token'],
  },
  {
    sectionId: 'about',
    label: '关于 CCLink Studio',
    description: '查看开源版本、许可证、本地优先与安全说明。',
    keywords: ['cclink', 'studio', 'oss', '开源'],
  },
]

export function searchSettings(value: string): SettingHit[] {
  const query = value.trim().toLowerCase()
  if (!query) return SETTINGS_SEARCH_INDEX.filter((item) => item.key)
  if (driveAliases.includes(query))
    return SETTINGS_SEARCH_INDEX.filter((item) => item.service === 'google-drive')
  const rank = (item: SettingHit) => {
    if ([item.label, item.key].some((v) => v?.toLowerCase() === query)) return 0
    if ([item.label, ...item.keywords].some((v) => v.toLowerCase().includes(query))) return 1
    return item.description.toLowerCase().includes(query) ? 2 : 3
  }
  return SETTINGS_SEARCH_INDEX.map((item) => ({ item, score: rank(item) }))
    .filter((row) => row.score < 3)
    .sort((a, b) => a.score - b.score)
    .map((row) => row.item)
}

export function settingRoute(hit: SettingHit): string {
  return 'search:' + (hit.key ?? hit.sectionId + '/' + hit.label)
}

/** 已拆分的旧搜索条目，外部定向仍可能使用其路由。 */
const LEGACY_ROUTES: Readonly<Record<string, string>> = {
  'search:about/开源壳边界': 'search:about/关于 CCLink Studio',
  'search:appearance/主题、字号与时区': 'search:theme',
  'search:appearance/工作台个性化': 'search:workbenchName',
}

export function settingTarget(route?: string) {
  const resolved = (route && LEGACY_ROUTES[route]) || route
  return SETTINGS_SEARCH_INDEX.find((item) => settingRoute(item) === resolved)
}
