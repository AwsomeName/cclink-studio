/**
 * A change to a document's text as the small pieces that actually changed (ADR 0054, P2). An
 * edit that moves a footprint and the tracks on its pads touches a few bytes in two places tens
 * of megabytes apart; keeping, sending and undoing it as those pieces (not as one range spanning
 * both) keeps undo history, view updates and re-reading of large boards small.
 *
 * A change is a list of steps applied one after another; each step is a list of non-overlapping
 * replacements given in the coordinates of the text before that step.
 */
import { commonPrefixLength, commonSuffixLength, type TextEdit } from './sexpr'

export interface Replacement {
  start: number
  before: string
  after: string
}

export type TextChange = Replacement[][]

/** Own copy of a piece, so it does not keep the whole text it was cut from alive. */
const own = (value: string): string => (value.length > 12 ? (' ' + value).slice(1) : value)

/** The replacements an edit list makes to `text` (sorted, with the text they replace). */
export function replacementsOf(text: string, edits: TextEdit[]): Replacement[] {
  return [...edits]
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map((edit) => ({
      start: edit.start,
      before: own(text.slice(edit.start, edit.end)),
      after: own(edit.text),
    }))
}

/** One replacement covering everything between the common start and end of two texts. */
export function changeBetween(from: string, to: string): TextChange {
  const prefix = commonPrefixLength(from, to)
  const suffix = commonSuffixLength(from, to, Math.min(from.length, to.length) - prefix)
  return [
    [
      {
        start: prefix,
        before: own(from.slice(prefix, from.length - suffix)),
        after: own(to.slice(prefix, to.length - suffix)),
      },
    ],
  ]
}

function applyStep(text: string, step: Replacement[], reverse: boolean): string {
  let out = ''
  let cursor = 0
  let delta = 0
  for (const piece of step) {
    // Going backward, positions are in the text after the step: shift by earlier pieces.
    const start = reverse ? piece.start + delta : piece.start
    const removed = reverse ? piece.after : piece.before
    out += text.slice(cursor, start) + (reverse ? piece.before : piece.after)
    cursor = start + removed.length
    delta += piece.after.length - piece.before.length
  }
  return out + text.slice(cursor)
}

export function applyForward(text: string, change: TextChange): string {
  return change.reduce((current, step) => applyStep(current, step, false), text)
}

export function applyBackward(text: string, change: TextChange): string {
  return [...change].reverse().reduce((current, step) => applyStep(current, step, true), text)
}

/** The change undone: steps in reverse order, each piece's before and after swapped. */
export function invertChange(change: TextChange): TextChange {
  return [...change].reverse().map((step) => {
    let delta = 0
    return step.map((piece) => {
      const inverted = { start: piece.start + delta, before: piece.after, after: piece.before }
      delta += piece.after.length - piece.before.length
      return inverted
    })
  })
}

/** Total size of the pieces (to decide whether a precise change is worth sending). */
export function changeSize(change: TextChange): number {
  return change.reduce(
    (sum, step) => sum + step.reduce((size, piece) => size + piece.after.length + 32, 0),
    0,
  )
}
