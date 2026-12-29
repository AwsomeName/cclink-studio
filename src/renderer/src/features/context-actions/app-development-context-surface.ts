import type { KeyboardEvent, MouseEvent } from 'react'
import type { ProductNode } from '@shared/app-development'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useProduct } from '../app-development/product-view-state'
import { useContextMenuStore } from './context-menu-store'
import type { ContextTarget } from './context-target'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
  isNativeEditableInputTarget,
} from './context-menu-trigger'

export type AppDevelopmentTarget = Extract<ContextTarget, { kind: 'app-development' }>
type Detail = Pick<AppDevelopmentTarget, 'reference' | 'item' | 'control' | 'title'>

function targetFor(node: ProductNode, detail: Detail): AppDevelopmentTarget {
  return {
    kind: 'app-development',
    workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
    productId: useProduct.getState().snapshot?.productId ?? null,
    nodeKey: node.key,
    nodeId: node.id,
    featureId: node.featureId,
    ...detail,
  }
}

export function showProductMenu(
  node: ProductNode,
  detail: Detail,
  focusReturn: HTMLElement,
  x: number,
  y: number,
) {
  useContextMenuStore.getState().show({ target: targetFor(node, detail), x, y, focusReturn })
}

export function productMenuEvents(
  node: ProductNode,
  detail: Detail,
  keyDown?: (event: KeyboardEvent<HTMLElement>) => void,
) {
  return {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      if (isNativeEditableInputTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      showProductMenu(node, detail, event.currentTarget, event.clientX, event.clientY)
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (!isContextMenuKeyboardEvent(event.nativeEvent)) return keyDown?.(event)
      if (isNativeEditableInputTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      useContextMenuStore
        .getState()
        .show(buildKeyboardContextMenuInput(targetFor(node, detail), event.currentTarget))
    },
  }
}
