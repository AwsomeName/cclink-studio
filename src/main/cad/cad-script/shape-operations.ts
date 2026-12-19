type Kernel = Record<string, any>

// The two-operand OCCT constructors already run the operation. Calling Build
// again recomputes every intersection. Preserve the normal simplification
// settings except on the STEP body and on individual section edges.
function evaluate(r: Kernel, op: Kernel, simplify: boolean) {
  try {
    if (!op.IsDone() || op.HasErrors()) throw Error('实体布尔运算失败')
    if (simplify) op.SimplifyResult(true, true, 0.001)
    return r.cast(op.Shape())
  } finally {
    op.delete()
  }
}
export function common(r: Kernel, a: Kernel, b: Kernel, simplify = true) {
  const oc = r.getOC()
  return evaluate(r, new oc.BRepAlgoAPI_Common(a.wrapped, b.wrapped), simplify)
}
export function cut(r: Kernel, a: Kernel, b: Kernel, simplify = true) {
  const oc = r.getOC()
  return evaluate(r, new oc.BRepAlgoAPI_Cut(a.wrapped, b.wrapped), simplify)
}
export function extend(r: Kernel, a: Kernel, b: Kernel) {
  const oc = r.getOC()
  return evaluate(r, new oc.BRepAlgoAPI_Fuse(a.wrapped, b.wrapped), false)
}
