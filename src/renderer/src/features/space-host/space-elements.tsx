import {
  cloneElement,
  createContext,
  createElement,
  useContext,
  type ReactElement,
  type ReactNode,
} from 'react'
import type { SpaceChild, SpaceComponents } from '@shared/ipc/personal-app'

export const SpaceElements = createContext<{ patch: SpaceComponents; slot: ReactNode } | null>(null)

// Called only from the reviewed build. Preserve refs, event handlers, keys and
// the original (possibly conditional or array-valued) React children.
export function useSpaceElement(file: string, fields: Record<string, () => string | number>) {
  const active = useContext(SpaceElements)
  if (!active) return unchanged
  return (
    at: number,
    element: ReactElement<{ children?: ReactNode; style?: React.CSSProperties }>,
  ) => {
    const edit = active.patch.elements[file + ':' + at]
    if (!edit || element.type !== edit.tag) return element
    const props = {
      ...edit.labels,
      ...(edit.style && { style: { ...element.props.style, ...edit.style } }),
    }
    if (!edit.children) return cloneElement(element, props)
    const children =
      edit.count === 0 ? [] : edit.count === 1 ? [element.props.children] : element.props.children
    if (!Array.isArray(children) || children.length !== edit.count) return element
    const render = (child: SpaceChild): ReactNode => {
      if (typeof child === 'string') return child
      if (typeof child === 'number') return children[child]
      if ('field' in child) return Object.hasOwn(fields, child.field) ? fields[child.field]() : null
      if ('slot' in child) return active.slot
      return createElement(child.tag, { style: child.style }, ...child.children.map(render))
    }
    return cloneElement(
      element,
      props,
      ...(edit.children.length ? edit.children.map(render) : [null]),
    )
  }
}
function unchanged(_at: number, element: ReactElement) {
  return element
}
