// This list is shared by the Codex inventory and the host's execution check.
// The model can propose edits but never gets a general writer for the project.
export const boardDesignTools = [
  'editor_list',
  'schematic_read',
  'board_read',
  'board_create',
  'board_update_from_schematic',
  'board_edit',
  'board_fill_zones',
] as const

export function requestsBoardDesign(message: string, attachedBoard = false): boolean {
  const text = message.normalize('NFKC').trim()
  // Discussion and work on the viewer itself do not need the board writer.
  if (
    /^(?:请|帮我|请帮我)?(?:解释|介绍|评估|讨论|分析一下|写.{0,6}(?:文章|文档)|撰写)/.test(text) &&
    !/[，。；,;\n].*(?:画|生成|布线|铺铜|改板)/.test(text)
  )
    return false
  if (
    /(?:pcb|绘板|电路板).{0,12}(?:录屏功能|查看功能|预览功能|设计说明书|编辑器|查看器)/i.test(text)
  )
    return false
  const board =
    /pcb|电路板|线路板|控制板|主控板|双层板|多层板|开发板|[四六]层板|画(?:个|一块|块)?板|(?:做|画|设计)(?:个|一块|块).{0,10}(?<!黑|白|面|模|看)板|板子|整板|印制板|布[好完]?线|铺铜|覆铜|过孔|飞线|走线|板框|焊盘|原理图.{0,20}板|circuit board/i
  const action =
    /设计|布局|布[好完]?线|做|画|绘|生成|调整|移动|摆|放置|旋转|接[好通到线]|连[线接]|布置|铺|覆铜|添加|加[个上]|修改|更改|更新|优化|建[个一板]|重排|导入|创建|完成|走线|补齐|改板|打板|(?:design|build|place|move|draw|create|route|lay ?out|edit|generate|update|finish|modify)\b/i
  const mountedEdit =
    attachedBoard &&
    /[a-z]+\d+|元件|封装|器件|芯片|布局|铜区|换层|换面|板上|位号|footprint/i.test(text)
  return (mountedEdit || board.test(text)) && action.test(text)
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
    '本地 KiCad 绘板使用 Studio 电路板工具。用 editor_list 定位工程，board_read 读取已有目标板，或用 board_create 新建空板，再按需调用 board_update_from_schematic、board_edit、board_fill_zones。一个工程有多个候选板且目标不明确时先询问。board_edit 可按顺序提供多个独立动作，Studio 逐项提交。每条 route 只提交一条连续路径及其过孔，不同支路各用一条 route。按顺序等待工具完成，分步失败先读取最新板面，保留已完成部分。能力不足时说明具体缺口。' +
    (waitBeforeBoardEdit(goal) ? '首次修改由工具等待画布确认，取消或超时后停止。' : '')
  )
}
