import { Fragment, Slice, type Node } from '@tiptap/pm/model'
import { TableMap } from '@tiptap/pm/tables'

/** GFM has no spans. Keep the value in the top-left slot and fill covered slots with blanks. */
function expandTable(table: Node): Node | null {
  // Clipboard span values are untrusted. Check the size before TableMap allocates a full grid.
  const ends = new Map<number, number>()
  let occupied = 0
  for (const [index, row] of table.children.entries()) {
    occupied -= ends.get(index) ?? 0
    let width = occupied
    for (const cell of row.children) {
      const { rowspan, colspan } = cell.attrs
      if (
        !Number.isSafeInteger(rowspan) ||
        !Number.isSafeInteger(colspan) ||
        rowspan < 1 ||
        colspan < 1
      )
        return null
      width += colspan
      if (rowspan > 1) {
        occupied += colspan
        ends.set(index + rowspan, (ends.get(index + rowspan) ?? 0) + colspan)
      }
    }
    if (width * table.childCount > 100_000) return null
  }
  const grid = TableMap.get(table)
  if (grid.problems?.some((problem) => problem.type === 'collision')) return null
  const seen = new Set<number>()
  const rows = table.children.map((row, y) => {
    const cells: Node[] = []
    const blank = row.firstChild?.type ?? table.type.schema.nodes.tableCell
    for (let x = 0; x < grid.width; x++) {
      const pos = grid.map[y * grid.width + x]
      if (!pos || seen.has(pos)) {
        cells.push(blank.createAndFill()!)
        continue
      }
      seen.add(pos)
      const cell = table.nodeAt(pos)!
      cells.push(
        cell.type.create(
          { ...cell.attrs, colspan: 1, rowspan: 1, colwidth: null },
          cell.content,
          cell.marks,
        ),
      )
    }
    return row.copy(Fragment.fromArray(cells))
  })
  return table.copy(Fragment.fromArray(rows))
}

/** Normalize before insertion so the visible grid matches the saved one, including cell breaks. */
export function normalizePastedMarkdownTables(slice: Slice): Slice | null {
  let invalid = false
  function visit(node: Node, inCell: boolean): Node {
    const role = node.type.spec.tableRole
    if (inCell && node.type.name === 'hardBreak' && node.type.schema.nodes.cellBreak)
      return node.type.schema.nodes.cellBreak.create()
    if (node.isLeaf) return node
    const inside = inCell || role === 'cell' || role === 'header_cell'
    const children = node.children.map((child) => visit(child, inside))
    const result = children.some((child, i) => child !== node.child(i))
      ? node.copy(Fragment.fromArray(children))
      : node
    if (
      role !== 'table' ||
      !children.some((row) =>
        row.children.some((cell) => cell.attrs.colspan > 1 || cell.attrs.rowspan > 1),
      )
    )
      return result
    const table = expandTable(result)
    if (!table) invalid = true
    return table ?? result
  }

  const content = slice.content.content.map((node) => visit(node, false))
  if (invalid) return null
  return content.some((node, i) => node !== slice.content.child(i))
    ? new Slice(Fragment.fromArray(content), slice.openStart, slice.openEnd)
    : slice
}
