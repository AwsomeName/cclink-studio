// Board design prompt hints and per-turn EDA tracking helpers.
// Board design never restricts Agent tool access or full-access permissions.
import { pdfTools } from '../pdf/pdf-tools'
export function boardDesignTools(pdfMounts?: readonly unknown[]) {
  return pdfMounts?.length ? [...boardTools, ...pdfTools] : boardTools
}
const boardTools = [
  'editor_list',
  'schematic_read',
  'board_read',
  'board_create',
  'board_update_from_schematic',
  'board_edit',
  'board_fill_zones',
] as const

const noEditClause =
  /^请?先?(?:不要|不用|不需要|无需|不必|别)(?:(?:修|更)?改|移动|调整|布线|画|设计|生成|铺铜)/

function isInquiry(text: string): boolean {
  if (
    /^(?:请问)?你?(?:能不能|能否|可否|可以|能)(?:请你)?帮我(?:设计|画|修改|移动|布线|调整|生成)/.test(
      text,
    )
  )
    return false
  return (
    noEditClause.test(text) ||
    /^(?:请帮我|请|帮我)?(?:只|仅|先)?(?:列出|查看|查一下|检查|说明|介绍|解释|分析|评估|讨论|总结|告诉我|什么是|写.{0,18}(?:文章|文档)|撰写)/.test(
      text,
    ) ||
    /(?:注意事项|哪些|什么|多少|几(?:层|个|条|种|毫米)|怎么|如何|是否|有没有|只读|不要改板|不用改板|[吗呢][?？]?$)/.test(
      text,
    ) ||
    /^(?:what|why|how|explain|list|describe|inspect|review)\b/i.test(text)
  )
}

function isStudyClause(clause: string): boolean {
  return /(?:学习|自学|复习|了解|看书|看教程|听课).{0,10}(?:pcb|电路板|布线|kicad)/i.test(clause)
}

// Firmware work may name the board it runs on. Keep such a clause only when the
// firmware is a reference or the clause also names an actual layout target.
function isFirmwareTask(clause: string): boolean {
  return (
    /固件|firmware|日志|串口驱动|程序|代码|串口打印/i.test(clause) &&
    !/根据|按照|按固件|参考|依据|基于|(?:固件|程序)(?:烧录|下载)接口/.test(clause) &&
    !/布[好完]?线|布局|铺铜|覆铜|过孔|走线|板框|焊盘|移动|(?:设计|画|做|生成).{0,12}(?:板|pcb)/i.test(
      clause,
    )
  )
}

export function requestsBoardDesign(message: string, attachedBoard = false): boolean {
  const text = message.normalize('NFKC').trim()
  const clauses = text
    .split(/[、，。；,;?\n]|然后|并且|并(?![联排行])|再/)
    .map((clause) => clause.trim())
    .filter(Boolean)
  // A question or study note cannot supply the board target or edit action.
  const tasks = clauses
    .map((clause) => clause.replace(/(?:和|与|及)\s*(?:BOM\b|物料清单)/gi, ''))
    .filter(
      (clause) =>
        !isStudyClause(clause) &&
        !isFirmwareTask(clause) &&
        !/(?:生成|导出|更新).*(?:\bBOM\b|物料清单)/i.test(clause),
    )
  const editClauses = tasks.filter((clause) => !isInquiry(clause))
  const edits = editClauses.join(',')
  if (!edits) return false
  if (
    /(?:pcb|绘板|电路板).{0,12}(?:录屏功能|查看功能|预览功能|设计说明书|编辑器|查看器)/i.test(text)
  )
    return false
  // Manufacturing data can be a read-only reference. Only explicit reconstruction
  // requests should hint board design.
  if (
    /(?:Gerber|光绘|铜层|抄板).{0,14}(?:解析器|查看器|编辑器|预览功能|导入功能|转换工具|功能开发)/i.test(
      text,
    )
  )
    return false
  if (
    /^(?:请|帮我|请帮我)?抄板/.test(edits) ||
    (/(?:Gerber|光绘|铜层|厂商板|抄板)/i.test(text) &&
      /复刻|还原|重建|抄板|反向绘制|导入.{0,12}铜层|铜层.{0,12}导入/.test(edits))
  )
    return true
  const board =
    /pcb|电路板|线路板|控制板|主控板|双层板|多层板|开发板|[四六]层板|画(?:个|一块|块)?板|(?:做|画|设计)(?:个|一块|块).{0,10}(?<!黑|白|面|模|看)板|板子|整板|印制板|布[好完]?线|铺铜|覆铜|过孔|飞线|走线|板框|焊盘|原理图.{0,20}板|circuit board/i
  const action =
    /复刻|还原|重建|抄板|设计|布局|布[好完]?线|做|画|绘|生成|调整|移动|摆|放置|旋转|接[好通到线]|连[线接]|布置|铺|覆铜|添加|加[个上]|修改|修复|更改|更新|优化|建[个一板]|重排|导入|创建|完成|走线|补齐|改板|打板|(?:design|build|place|move|draw|create|route|lay ?out|edit|generate|update|finish|modify)\b/i
  const boardElement = /[a-z]+\d+|元件|封装|器件|芯片|布局|铜区|换层|换面|板上|位号|footprint/i
  const hasBoardContext = attachedBoard || tasks.some((clause) => board.test(clause))
  return editClauses.some(
    (clause) =>
      action.test(clause) && (board.test(clause) || (hasBoardContext && boardElement.test(clause))),
  )
}

export function waitBeforeBoardEdit(goal = '') {
  return (
    !/(?:不用|不要|无需|不必)等我/.test(goal) &&
    /等我(?:点(?:击)?|按|说|确认|通知|准备好)?[「“" ]*开始|等我(?:录屏|准备好)再|wait for (?:me|my (?:cue|signal))/i.test(
      goal,
    )
  )
}

export function boardDesignHint(goal: string) {
  return (
    '本地 KiCad 绘板使用 Studio 电路板工具。用 editor_list 定位工程，board_read 读取已有目标板，或用 board_create 新建空板，再按需调用 board_update_from_schematic、board_edit、board_fill_zones。一个工程有多个候选板且目标不明确时先询问。board_edit 可按顺序提供多个独立动作，Studio 逐项提交。每条 route 只提交一条连续路径及其过孔，不同支路各用一条 route。按顺序等待工具完成，分步失败先读取最新板面，保留已完成部分。先看 board_read 返回的文档版本、磁盘冲突和审阅状态。遇到冲突停止改板，保留草稿，请用户在原标签比较处理。不要建议关闭、不保存再打开。无冲突时沿用当前画布。工具缺少导入或查阅能力时说明具体缺口，不得推断已写盘或绕过文档服务。' +
    (waitBeforeBoardEdit(goal) ? '首次修改由工具等待画布确认，取消或超时后停止。' : '')
  )
}
