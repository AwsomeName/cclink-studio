import { z } from 'zod'
import { cadScriptRequest } from '../../../shared/cad/cad-script'

export const CAD_RUN_SCRIPT_TOOL = 'cad_run_script'

const DESCRIPTION = `自由 3D 建模：用 replicad（OpenCascade B-rep 内核）写一段 JavaScript 函数体并 return 实体。Studio 在隔离进程中执行，实测尺寸并检查实体有效性，通过后在 产品造型/<版本ID>/ 下保存 model.step（可制造）、model.stl（预览）、model.js（脚本）和 revision.json，并自动打开预览。
单位 mm，Z 向上。每次修改都要提交完整脚本；用 sourceId 指向上一版，形成版本链。结构设计里改用 partDir 指向可写零件目录，结果原地替换该零件（已采纳版本保留在 V*.step），不新建 产品造型/ 版本。失败时不会生成版本，请读报错后修正脚本重试。
可直接使用的全局函数（不要 import/require）：
- 基本体：makeBaseBox(x, y, z)（XY 居中、底面 z=0）、makeBox([x1,y1,z1],[x2,y2,z2])、makeCylinder(r, h, [x,y,z]?, [dx,dy,dz]?)（底面圆心在该点，沿方向拉伸）、makeSphere(r)
- 草图：drawRectangle(w,h)、drawRoundedRectangle(w,h,r)、drawCircle(r)、drawPolysides(r,n)、draw([x,y]).lineTo([x,y]).hLine(d).vLine(d).line(dx,dy).threePointsArcTo([终点x,y],[中间点x,y]).close()；2D 图形可 .translate(dx,dy)、.fuse/.cut 另一个 2D 图形；然后 .sketchOnPlane('XY'|'XZ'|'YZ', [x,y,z] 或偏移值) 再 .extrude(长度)；草图也可 .revolve('Z')、.loftWith(另一草图)
- 实体方法：.fuse(s) .cut(s) .intersect(s) .translate([x,y,z]) .rotate(角度°, [原点], [轴]) .mirror('XY'|'XZ'|'YZ') .clone()
- 圆角/倒角：.fillet(r, (e) => e.inDirection('Z'))、.chamfer(d, (e) => e.inPlane('XY', 20))；边筛选器 EdgeFinder：inDirection、inPlane、ofLength、containsPoint、parallelTo、either([...])、not(...)
- 抽壳：.shell(壁厚, (f) => f.inPlane('XY', 顶面z))，移除选中的面并向内抽壳；面筛选器 FaceFinder：inPlane、parallelTo、ofSurfaceType('PLANE')、containsPoint
- 多个实体可 return [a, b]（合并为组合体）；console.log 的输出会回传
- baseStepPath 或父版带基体时，变量 base 是导入的实体，例如 return base.cut(makeCylinder(2, 50, [0,0,-10]))
建模建议：先做主体，再做布尔，最后倒圆角/倒角；圆角半径要小于相邻边长和壁厚；抽壳通常放在倒圆角之前；孔类特征用略长于材料的圆柱去切，避免共面。`

const json = z.toJSONSchema(cadScriptRequest, { target: 'draft-7' })

export const cadScriptToolDefinition = {
  name: CAD_RUN_SCRIPT_TOOL,
  description: DESCRIPTION,
  inputSchema: {
    type: 'object' as const,
    properties: json.properties ?? {},
    required: json.required,
  },
  annotations: { readOnlyHint: false, destructiveHint: false },
}
