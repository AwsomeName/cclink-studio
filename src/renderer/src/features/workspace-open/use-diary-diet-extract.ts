import { useCallback, useEffect, useRef, useState } from 'react'
import { DIET_EXTRACT_BATCH, type DietExtractRow } from '@shared/diet/diary-diet-extract'
import { shiftDate, type DiaryLedgerRow } from '../space-views/diary-ledger'

/** Same span as the 饮食 page's charts, plus the next morning's diary that describes the last day. */
const DAYS = 30

export interface DiaryDietExtract {
  rows: DiaryLedgerRow[]
  /** Diaries still waiting for the AI in this pass. */
  pending: number
  error: string
  retry: () => void
}

/** Meals the AI finds in diary text, batch by batch, newest first; `enabled` only on 饮食. */
export function useDiaryDietExtract({
  enabled,
  workspacePath,
  diaries,
  today,
  revision,
}: {
  enabled: boolean
  workspacePath: string
  diaries: Array<{ path: string; year: string; month: string; day: string }>
  today: string
  revision: number
}): DiaryDietExtract {
  const [found, setFound] = useState<DietExtractRow[]>([])
  const [pending, setPending] = useState(0)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const handledAttempt = useRef(0)
  const start = shiftDate(today, -(DAYS - 1))
  const key = enabled
    ? diaries
        .map((file) => ({
          date: `${file.year}-${file.month}-${file.day}`,
          path: file.path.slice(workspacePath.length + 1),
        }))
        .filter((file) => file.date >= start && file.date <= today)
        .map((file) => `${file.date} ${file.path}`)
        .join('\n')
    : ''
  useEffect(() => {
    const items = key
      ? key.split('\n').map((line) => ({ date: line.slice(0, 10), path: line.slice(11) }))
      : []
    const retry = attempt !== handledAttempt.current
    handledAttempt.current = attempt
    let alive = true
    setPending(items.length)
    setError('')
    if (!items.length) setFound([])
    void (async () => {
      const rows: DietExtractRow[] = []
      let problem = ''
      for (let index = 0; index < items.length && alive; index += DIET_EXTRACT_BATCH) {
        const batch = items.slice(index, index + DIET_EXTRACT_BATCH)
        const result = await window.cclinkStudio.diet.extractDiaries({
          workspacePath,
          diaries: batch,
          retry,
        })
        if (!alive) return
        if (result.success) rows.push(...result.data.rows)
        const failure = result.success ? result.data.error : result.error
        const left = items.length - index - batch.length
        // Keep what an earlier pass showed until this one has covered every diary.
        setFound((previous) =>
          left
            ? [
                ...rows,
                ...previous.filter(
                  (row) =>
                    !items.slice(0, index + batch.length).some((i) => i.date === row.diaryDate),
                ),
              ]
            : [...rows],
        )
        setPending(left)
        if (failure) {
          problem = failure
          // Without a working AI the remaining batches would only wait and fail the same way.
          if (!rows.length) break
        }
      }
      if (!alive) return
      setPending(0)
      setError(problem)
    })().catch((e) => {
      if (!alive) return
      setPending(0)
      setError(String(e))
    })
    return () => {
      alive = false
    }
  }, [key, workspacePath, revision, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return {
    rows: found.map((row) => ({
      date: row.date,
      source: { kind: 'diary', diaryDate: row.diaryDate, extracted: true },
      cells: { 饮食: row.text },
    })),
    pending,
    error,
    retry,
  }
}

/** A day's own 今日/昨日饮食 line is what the user wrote on purpose; it replaces extracted text. */
export function withExtracted(
  header: DiaryLedgerRow[],
  extracted: DiaryLedgerRow[],
): DiaryLedgerRow[] {
  const written = new Set(header.map((row) => row.date))
  return [...header, ...extracted.filter((row) => !written.has(row.date))]
}
