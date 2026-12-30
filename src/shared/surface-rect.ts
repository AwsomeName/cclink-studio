export interface SurfaceRect {
  x: number
  y: number
  width: number
  height: number
}
export function intersectsSurface(area: SurfaceRect, box: SurfaceRect): boolean {
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.x < area.x + area.width &&
    box.x + box.width > area.x &&
    box.y < area.y + area.height &&
    box.y + box.height > area.y
  )
}
