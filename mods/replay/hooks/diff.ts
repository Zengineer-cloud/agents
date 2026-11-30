// Pure rules for the replay: the line diff of one edit, as unified-diff hunks
// the engine's Code element draws. No `$`, so `claude plugin test` runs them directly.

import type { Step } from '../types'

export type Op = { op: ' ' | '+' | '-'; text: string }

// Unchanged lines kept on each side of a change.
const CONTEXT = 2
// Past this many table cells the changed middle is shown as all removed, then
// all added: an exact diff of two long texts would stall the hook.
const MAX_CELLS = 250_000
// A step keeps this many diff lines; the rest is counted, not kept.
export const MAX_LINES = 200

export function lines(text: string): string[] {
  if (text === '') return []
  const out = text.replace(/\r\n/g, '\n').split('\n')
  if (out[out.length - 1] === '') out.pop()
  return out
}

// The changed middle of two texts, by longest common subsequence.
function middle(a: string[], b: string[]): Op[] {
  const removed: Op[] = a.map(text => ({ op: '-', text }))
  const added: Op[] = b.map(text => ({ op: '+', text }))
  if (!a.length || !b.length || a.length * b.length > MAX_CELLS) return [...removed, ...added]
  const width = b.length + 1
  const table = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const out: Op[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: ' ', text: a[i] })
      i++
      j++
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) out.push(removed[i++])
    else out.push(added[j++])
  }
  return [...out, ...removed.slice(i), ...added.slice(j)]
}

// A line diff. The shared head and tail are set aside first, so a small change
// to a long file stays cheap.
export function diff(before: string, after: string): Op[] {
  const a = lines(before)
  const b = lines(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const same = (list: string[]): Op[] => list.map(text => ({ op: ' ', text }))
  return [...same(a.slice(0, head)), ...middle(a.slice(head, a.length - tail), b.slice(head, b.length - tail)), ...same(a.slice(a.length - tail))]
}

// A Code element takes tab and newline as its only control characters.
const printable = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')

// Unified-diff hunks for `ops`, numbered from line 1. Each hunk is cut whole
// lines at a time, so its header always matches its body.
export function hunks(ops: Op[]): { text: string; added: number; removed: number; cut: number } {
  const isNear = (k: number) => ops.slice(Math.max(0, k - CONTEXT), k + CONTEXT + 1).some(o => o.op !== ' ')
  const out: string[] = []
  let open: { oldStart: number; newStart: number; body: Op[] } | undefined
  const close = () => {
    if (!open) return
    const oldCount = open.body.filter(o => o.op !== '+').length
    const newCount = open.body.filter(o => o.op !== '-').length
    // A side with no lines names the line before it, as `diff -u` does.
    out.push(`@@ -${oldCount ? open.oldStart : open.oldStart - 1},${oldCount} +${newCount ? open.newStart : open.newStart - 1},${newCount} @@`)
    out.push(...open.body.map(o => o.op + printable(o.text)))
    open = undefined
  }
  let oldLine = 1
  let newLine = 1
  let shown = 0
  let cut = 0
  let added = 0
  let removed = 0
  ops.forEach((o, k) => {
    if (o.op === '+') added++
    if (o.op === '-') removed++
    if (!isNear(k)) close()
    else if (shown >= MAX_LINES) cut++
    else {
      open ??= { oldStart: oldLine, newStart: newLine, body: [] }
      open.body.push(o)
      shown++
    }
    if (o.op !== '+') oldLine++
    if (o.op !== '-') newLine++
  })
  close()
  return { text: out.join('\n'), added, removed, cut }
}

export function step(tool: Step['tool'], file: string, note: string, before: string, after: string): Step {
  const made = hunks(diff(before, after))
  return { tool, file, note, added: made.added, removed: made.removed, cut: made.cut, hunks: made.text }
}

// The file's text after an Edit call, worked out from its text before.
export const applied = (before: string, oldText: string, newText: string, all: boolean) =>
  all ? before.split(oldText).join(newText) : before.replace(oldText, () => newText)

// Z:\repo\src\a.ts under Z:/repo → src/a.ts. A file outside `cwd` keeps its full path.
export function relative(cwd: string, path: string): string {
  const slashes = (p: string) => p.replace(/\\/g, '/')
  const base = `${slashes(cwd).replace(/\/$/, '')}/`
  const full = slashes(path)
  return full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : full
}

// The first `rows` lines of a step's hunks, for a place with little room.
export const head = (text: string, rows: number) => text.split('\n').slice(0, rows).join('\n')
