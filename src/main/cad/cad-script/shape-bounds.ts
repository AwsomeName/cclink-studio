type Kernel = Record<string, any>

// Conservative analytic bounds for rejection tests and ray lengths only.
// AddOptimal spends most of its time finding exact extrema of distant splines.
// Never use the enclosure as a measurement or a substitute for a distance test.
export function enclosure(r: Kernel, shape: Kernel): number[][] {
  const box = new r.BoundingBox()
  try {
    r.getOC().BRepBndLib.Add(shape.wrapped, box.wrapped, false)
    return box.bounds
  } finally {
    box.delete()
  }
}
