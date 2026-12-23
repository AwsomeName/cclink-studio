import type { BrowserActionLog } from './browser-task-types'

// These are the action names recorded by BrowserToolModule. A page observation
// can verify a result, but cannot stand in for the requested interaction.
const evidence = {
  observe: ['screenshot', 'extract', 'inputValue', 'frameContent', 'waitForSelector'],
  activate: ['click', 'mouseClick', 'press', 'pressKey'],
  input: ['fill', 'select'],
  upload: ['uploadFile'],
  refresh: ['reload'],
  scroll: ['scroll'],
  choose: ['check', 'uncheck', 'select', 'click', 'mouseClick'],
  navigate: [
    'navigate',
    'newTab',
    'switchTab',
    'goBack',
    'goForward',
    'click',
    'mouseClick',
    'press',
    'pressKey',
  ],
}
type Evidence = keyof typeof evidence | 'submit'
export type BrowserRequirement = 'answer' | 'action' | Evidence[]

const question =
  /哪里|哪儿|在哪|哪个|哪一|哪些|找不到|干嘛|怎样|如何|怎么|咋|为啥|为何|为什么|什么|有何|意思|区别|解释|说明一下|教我|分析.{0,15}(?:图|原因)|对不对|是不是|[吗呢么]$|^(?:where|what|why|how|which|explain)\b/i
const guidance =
  /(?:怎么|如何|怎样|在哪[里儿]?|哪里|应该|该)(?:才能|可以|去)?(?:点|操作|打开|进入|填|选|提交|发布|登录|上传|查|看|保存|删除|下载)|^点击.{0,40}会|^(?:how (?:do i|can i|to)|where (?:do i|can i)|what should i)\b/i
const delegation =
  /(?:帮我|替我|直接|麻烦你|你能否?|请你?|然后|顺便|再|并且?)\s*(?:去|把.{0,24}?)?(?:点|打开|进入|填|输|提交|发布|登录|上传|查看|读取|操作)|\b(?:can|could|would|will) you (?!explain|tell me|describe|show me how)/i
const liveRead =
  /查[看询]|查一下|看一下|看看|读取|核[对验]|检查|确认一下|截个图|截取|\b(?:check|inspect|read|verify|look up)\b/i
const liveData = /(?:当前|现在|实时|最新).{0,40}(?:数据|余额|价格|状态|显示|内容|记录|订单)/
const otherAction = /下载|切换|执行|操作|搜索|\b(?:download|search)\b/i
const requests: [Evidence, RegExp][] = [
  ['activate', /点击|点开|点一?下|登录|保存|删除|\b(?:click|save|delete)\b/i],
  ['choose', /勾选|选择/],
  ['upload', /上传|\bupload\b/i],
  ['refresh', /刷新|\brefresh\b/i],
  ['scroll', /滚动|\bscroll\b/i],
  ['input', /填写|填入|输入|修改|\b(?:fill|type)\b/i],
  ['navigate', /打开|进入|访问|\b(?:open|visit|navigate)\b/i],
  ['submit', /提交|发布|发送|\b(?:submit|publish|send)\b/i],
]

/** Use the untruncated user message, never the mounted resource text or the model's answer. */
export function browserRequirement(message: string): BrowserRequirement {
  const required = new Set<Evidence>()
  let asksQuestion = false
  let needsAction = false
  for (const part of message.split(/[，,。！？!?；;\n]+/)) {
    let text = part
      .trim()
      .replace(/^(?:不要|不用|无需|别)(?:实际|直接)?(?:操作网页|操作|点击|打开|提交|调用工具)/, '')
    if (!text) continue
    asksQuestion ||= question.test(text)
    const delegated = delegation.test(text)
    const how = text.search(guidance)
    if (!delegated && how >= 0) {
      // A preceding imperative still needs evidence ("打开网页告诉我怎么填").
      const prefix = text.slice(0, how)
      if (!liveRead.test(prefix) && !requests.some(([, pattern]) => pattern.test(prefix))) continue
      text = prefix
    }
    const image = /截图|图片|图中|图里|screenshot/i.test(text)
    if ((!image && liveRead.test(text)) || liveData.test(text)) required.add('observe')

    // An action label in “提交按钮在哪里” only identifies the control.
    const request = text
      .replace(/登录(?=页)|(?:登录|打开|提交|发布|上传|保存)(?=失败|不了|出错|报错|不成功)/g, '')
      .replace(
        /(?:提交|发布|发送|输入|登录|上传|下载|保存|删除|操作)(?=按钮|入口|选项|菜单|功能|框|控件)/g,
        '',
      )
    for (const [kind, pattern] of requests) {
      if (pattern.test(request)) required.add(kind)
    }
    if (/点击.{0,12}(?:提交|发布|发送)按钮/.test(text)) required.add('submit')
    needsAction ||= otherAction.test(request) || delegated
  }
  if (required.size) return [...required]
  return asksQuestion && !needsAction ? 'answer' : 'action'
}

const claimedAction =
  /(?:已经?|刚刚|帮你|我)(?:成功|为你|帮你|在[^。\n]{0,20})?\s*(?:打开|进入|点击|点开|填写|填入|输入|提交|发布|保存|发送|删除|修改|上传|登录)|(?:打开|点击|提交|发布|保存|发送|上传|登录)(?:成功|完成|好了)|\b(?:i(?:'ve| have)? |successfully )(?:opened|clicked|filled|submitted|published|saved|sent|checked)\b/i

const interactions = [
  ...evidence.activate,
  ...evidence.input,
  ...evidence.navigate,
  ...evidence.choose,
  ...evidence.upload,
  ...evidence.scroll,
  ...evidence.refresh,
]

export function browserEvidenceSatisfied(
  requirement: BrowserRequirement | undefined,
  logs: BrowserActionLog[],
  data: unknown,
): boolean {
  const result = data && typeof data === 'object' && 'result' in data ? data.result : null
  if (!logs.length) {
    return (
      requirement === 'answer' &&
      typeof result === 'string' &&
      !!result.trim() &&
      !claimedAction.test(result) &&
      !/(?:已|我)(?:经|刚刚)?(?:读取|查看|检查)(?:了)?(?:网页|页面|当前页)/.test(result)
    )
  }
  if (logs.at(-1)?.status !== 'succeeded' || logs.some((log) => log.status === 'started'))
    return false
  const recent = [...logs].reverse()
  const last = (actions: string[]) => recent.find((log) => actions.includes(log.action))
  const interaction = last(interactions)
  if (interaction && interaction.status !== 'succeeded') return false
  if (
    requirement === 'answer' &&
    !interaction &&
    typeof result === 'string' &&
    claimedAction.test(result)
  ) {
    return false
  }
  if (!Array.isArray(requirement)) return true
  return requirement.every((kind) => {
    if (kind === 'submit') {
      const submit = last(evidence.activate)
      const observation = last(evidence.observe)
      const input = last(evidence.input)
      return (
        submit?.status === 'succeeded' &&
        (!input || logs.indexOf(input) < logs.indexOf(submit)) &&
        observation?.status === 'succeeded' &&
        logs.indexOf(observation) > logs.indexOf(submit)
      )
    }
    return last(evidence[kind])?.status === 'succeeded'
  })
}
