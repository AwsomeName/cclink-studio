export interface CapabilityDefinition {
  id: string
  source: 'builtin' | 'html'
  sidebar: string
  target: string
  instructions: string
}
export const fileCapabilities = {
  writing: {
    id: 'writing',
    source: 'builtin',
    sidebar: 'writing',
    target: 'Markdown',
    instructions:
      '写作：先核对当前文稿。默认只修改当前打开的文稿，仅在用户明确提到要修改其他文件时才改其他文件。没有文稿路径时先核对目标。',
  },
  'video-creation': {
    id: 'video-creation',
    source: 'builtin',
    sidebar: 'video-creation',
    target: 'video-project.json',
    instructions:
      '视频创作：先读取工程目录的 video-project.json 核对 scenes、镜头 id、时长、口播、字幕、画面说明和素材。用 video_update_storyboard 按 sceneId 只改需要修改的字段，projectDir 为工程目录，换素材用 assetPath。不要直接写工程 JSON，不要自行运行 FFmpeg 或调用付费生成。修改主分镜后 Studio 会在本轮结束时自动渲染预览。',
  },
  'product-shape': {
    id: 'product-shape',
    source: 'builtin',
    sidebar: 'product-shape',
    target: '产品设计',
    instructions:
      '- 当用户仅要求整理喇叭尺寸或分析配合时，不运行建模、不写文件。整理喇叭尺寸只依据明确的实测或图纸，不按像素估算。缺读数先问，资料全时在回复末尾单列一行 SPEAKER 后接 JSON，仅包含 shape（round 或 box）、width（直径或宽）、height（总厚），矩形另含 length（长），单位 mm，数字不带单位。\n' +
      '- 用户要求在 Bambu Studio 打开时，用 cad_open_in_bambu_studio 指定 partDir（如 产品设计/底座）和用户指定的已锁定 versionFile（如 V2.step）。系统受理后请用户在 Bambu Studio 确认模型。\n' +
      '- 零件修改：先读当前零件目录的 design.json 核对原件、装配、已采纳版本和试装记录。目标副本已完成定位，只修改工作副本，不得写入 design.json、原件、历史文件或 V*.step。先读目录里的 model.js（有的话）和 revision.json 了解当前外形，再用 cad_run_script 提交完整的新脚本，并传 partDir=该零件目录，结果会原地替换零件；目录里没有 model.js 时，脚本以变量 base（原 STEP）为基体修改。不要新建 产品造型/ 版本。用户在 3D 里点选的位置以「点选位置 (x, y, z) mm」给出，坐标就是零件自身坐标，可用 EdgeFinder/FaceFinder 的 containsPoint 选中那里。生成后看实测尺寸是否符合要求，不符合就改脚本重试。',
  },
  'circuit-design': {
    id: 'circuit-design',
    source: 'builtin',
    sidebar: 'circuit-design',
    target: 'KiCad',
    instructions:
      '电路设计：先核对当前板、图纸和用户要求。只问问题时不改文件。先用 schematic_read / board_read 看最新图纸，需要器件时用 schematic_search_symbols。补编号先核对图纸实例、元件和用户确认的大写 C 加数字编号，只用 schematic_edit 的 set_field 修改原理图编号属性，禁止猜编号或改板上型号。改图用 schematic_edit、board_edit，需要更新封装或铺铜时按请求用 board_update_from_schematic、board_fill_zones。改动交给原编辑器审阅、撤销和保存。不要登录、上传、付款或代下单。',
  },
  production: {
    id: 'production',
    source: 'builtin',
    sidebar: 'production',
    target: '生产资料',
    instructions:
      '硬件生产：按当前板子目录使用 hardware_inspect_production_package 检查资料。需要生成报告时用 hardware_write_production_report 更新检查报告.md 自动结果区，保留手工备注。指出问题对应的实际位号。',
  },
} as const satisfies Record<string, CapabilityDefinition>
export function fileCapabilityForConversation(id: string) {
  if (/^design-[a-f0-9]{64}$/.test(id)) return fileCapabilities['product-shape']
  if (/^circuit-[a-f0-9]{64}$/.test(id)) return fileCapabilities['circuit-design']
  if (/^board-[a-f0-9]{64}$/.test(id)) return fileCapabilities.production
  if (/^document-[a-f0-9]{64}$/.test(id)) return fileCapabilities.writing
  if (/^video-[a-f0-9]{64}$/.test(id)) return fileCapabilities['video-creation']
}

export function capabilityCatalog(
  items: readonly { identity: string }[],
  local = true,
): CapabilityDefinition[] {
  return [
    ...(local ? Object.values(fileCapabilities) : []),
    ...items.map((item) => ({
      id: item.identity,
      source: 'html' as const,
      sidebar: 'custom-capability',
      target: '能力目录',
      instructions: 'instructions.md',
    })),
  ]
}
