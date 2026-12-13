/**
 * Sends document snapshots to a view as a patch when the view already holds the previous
 * revision (ADR 0054). A large board's text is tens of megabytes; an edit changes a few
 * hundred bytes of it, so the view gets the changed range instead of the whole text.
 */
import type { KicadDocumentSnapshot } from '../ipc/eda'
import { commonPrefixLength, commonSuffixLength } from './sexpr'
import { applyForward, changeSize, type TextChange } from './text-change'

/** What a view was sent at one revision. */
export interface SentDocumentState {
  revision: number
  text: string
  review: KicadDocumentSnapshot['review']
}

/** Replaces the text (and an unchanged review baseline) with a patch against `known`. */
export function compactSnapshot(
  snapshot: KicadDocumentSnapshot,
  known: SentDocumentState | undefined,
  /** The exact pieces changed since `known` (from the document service), when known. */
  change?: TextChange | null,
): KicadDocumentSnapshot {
  if (!known || known.revision > snapshot.revision) return snapshot
  if (change && changeSize(change) < snapshot.text.length / 2) {
    return withReview(
      { ...snapshot, text: '', textChange: { baseRevision: known.revision, change } },
      snapshot,
      known,
    )
  }
  const prefix = commonPrefixLength(known.text, snapshot.text)
  const suffix = commonSuffixLength(
    known.text,
    snapshot.text,
    Math.min(known.text.length, snapshot.text.length) - prefix,
  )
  const compact: KicadDocumentSnapshot = {
    ...snapshot,
    text: '',
    textPatch: {
      baseRevision: known.revision,
      start: prefix,
      end: known.text.length - suffix,
      text: snapshot.text.slice(prefix, snapshot.text.length - suffix),
    },
  }
  return withReview(compact, snapshot, known)
}

/** Leaves out a review baseline the view already holds. */
function withReview(
  compact: KicadDocumentSnapshot,
  snapshot: KicadDocumentSnapshot,
  known: SentDocumentState,
): KicadDocumentSnapshot {
  if (
    snapshot.review &&
    known.review &&
    known.review.origin === snapshot.review.origin &&
    known.review.baselineText === snapshot.review.baselineText
  ) {
    compact.review = { origin: snapshot.review.origin, baselineText: '' }
    compact.reviewUnchanged = true
  }
  return compact
}

/**
 * The full snapshot from a possibly compacted one; null when it is a patch against a revision
 * other than `previous` (the view then asks for the whole text).
 */
export function expandSnapshot(
  previous: KicadDocumentSnapshot | null,
  next: KicadDocumentSnapshot,
): KicadDocumentSnapshot | null {
  if (!next.textPatch && !next.textChange && !next.reviewUnchanged) return next
  const base = next.textPatch?.baseRevision ?? next.textChange?.baseRevision
  if (!previous || base !== previous.revision) return null
  if (next.reviewUnchanged && !previous.review) return null
  const { textPatch, textChange, reviewUnchanged: _unchanged, ...rest } = next
  const text = textChange
    ? applyForward(previous.text, textChange.change)
    : textPatch
      ? previous.text.slice(0, textPatch.start) +
        textPatch.text +
        previous.text.slice(textPatch.end)
      : previous.text
  return {
    ...rest,
    text,
    review:
      next.reviewUnchanged && next.review && previous.review
        ? { origin: next.review.origin, baselineText: previous.review.baselineText }
        : next.review,
  }
}
