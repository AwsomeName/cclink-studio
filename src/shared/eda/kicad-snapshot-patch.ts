/**
 * Sends document snapshots to a view as a patch when the view already holds the previous
 * revision (ADR 0054). A large board's text is tens of megabytes; an edit changes a few
 * hundred bytes of it, so the view gets the changed range instead of the whole text.
 */
import type { KicadDocumentSnapshot } from '../ipc/eda'
import { commonPrefixLength, commonSuffixLength } from './sexpr'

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
): KicadDocumentSnapshot {
  if (!known || known.revision > snapshot.revision) return snapshot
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
  if (!next.textPatch && !next.reviewUnchanged) return next
  if (!previous || next.textPatch?.baseRevision !== previous.revision) return null
  if (next.reviewUnchanged && !previous.review) return null
  const { textPatch, reviewUnchanged: _unchanged, ...rest } = next
  const text =
    previous.text.slice(0, textPatch.start) + textPatch.text + previous.text.slice(textPatch.end)
  return {
    ...rest,
    text,
    review:
      next.reviewUnchanged && next.review && previous.review
        ? { origin: next.review.origin, baselineText: previous.review.baselineText }
        : next.review,
  }
}
