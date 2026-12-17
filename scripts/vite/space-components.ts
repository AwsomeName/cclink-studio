import fields from '../../resources/personal-app/component-fields.json'
import ts from 'typescript'
import type { Plugin } from 'vite'

// The reviewed build and offline compiler address a JSX element by its position
// in the same pinned source. Never run this plugin on a user's workspace.
export function spaceComponents(): Plugin {
  return {
    name: 'reviewed-space-components',
    enforce: 'pre',
    transform(code, id) {
      const match = /\/src\/renderer\/src\/features\/space-views\/([\w-]+\.tsx)$/.exec(id)
      if (!match) return
      const file = ts.createSourceFile(match[1], code, ts.ScriptTarget.Latest, true)
      const edits: [number, string][] = []
      function visit(node: ts.Node) {
        const native =
          ts.isJsxElement(node) && /^[a-z]/.test(node.openingElement.tagName.getText(file))
        const child = ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)
        if (native)
          edits.push([
            node.getStart(file),
            (child ? '{' : '') + '__spaceElement(' + node.getStart(file) + ',',
          ])
        ts.forEachChild(node, visit)
        if (native) edits.push([node.end, child ? ')}' : ')'])
      }
      for (const statement of file.statements) {
        if (
          !ts.isFunctionDeclaration(statement) ||
          !statement.body ||
          !/^[A-Z]/.test(statement.name?.text ?? '')
        )
          continue
        // These names are fixed at build time. Only the reviewed component
        // can read them. Values never enter the sandbox or IPC.
        const names = fields[statement.name!.text as keyof typeof fields] ?? []
        const readers = names.map((field) => JSON.stringify(field) + ':()=>' + field).join(',')
        edits.push([
          statement.body.getStart(file) + 1,
          '\nconst __spaceElement = __useSpaceElement(' +
            JSON.stringify(match[1]) +
            ',{' +
            readers +
            '})\n',
        ])
        visit(statement.body)
      }
      if (!edits.length) return
      let result =
        "import {useSpaceElement as __useSpaceElement} from '../space-host/space-elements'\n"
      let cursor = 0
      for (const [pos, text] of edits) {
        result += code.slice(cursor, pos) + text
        cursor = pos
      }
      return { code: result + code.slice(cursor), map: null }
    },
  }
}
