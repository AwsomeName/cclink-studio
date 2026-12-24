import { useLayoutEffect, useRef, type RefObject } from 'react'
import { sceneScroll } from './search-store'

/** 本地结果会异步补齐，列表够长后才能回到原位置。用户滚动后立即停止恢复。 */
export function useSceneScroll(
  list: RefObject<HTMLDivElement | null>,
  key: string,
  shown: boolean,
  size: number,
) {
  const target = useRef(0)
  useLayoutEffect(() => {
    target.current = shown ? (sceneScroll.get(key) ?? 0) : 0
  }, [key, shown])
  useLayoutEffect(() => {
    const node = list.current
    if (!node || !target.current) return
    node.scrollTop = target.current
    if (Math.abs(node.scrollTop - target.current) < 2) target.current = 0
  }, [list, key, shown, size])
  return {
    save: () => {
      if (!target.current && list.current) sceneScroll.set(key, list.current.scrollTop)
    },
    release: () => {
      target.current = 0
    },
    reset: () => {
      target.current = 0
      sceneScroll.delete(key)
      if (list.current) list.current.scrollTop = 0
    },
  }
}
