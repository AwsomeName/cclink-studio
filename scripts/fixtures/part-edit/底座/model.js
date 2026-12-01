let s = makeBaseBox(60, 40, 20).fillet(2, (e) => e.inDirection('Z'))
for (const [x, y] of [[-25, -15], [25, -15], [-25, 15], [25, 15]]) {
  s = s.cut(makeCylinder(1.6, 30, [x, y, -5]))
}
return s