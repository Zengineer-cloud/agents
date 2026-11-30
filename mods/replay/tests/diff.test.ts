import { describe, expect, test } from 'claude-code/testing'

import { MAX_LINES, applied, diff, head, hunks, lines, relative, step } from '../hooks/diff'

const text = (n: number, mark = '') => Array.from({ length: n }, (_, i) => `line ${i + 1}${mark}`).join('\n')

describe('diff', () => {
  test('lines drops the last newline and reads CRLF', () => {
    expect(lines('a\r\nb\n')).toEqual(['a', 'b'])
    expect(lines('')).toEqual([])
  })
  test('a changed line is one removal and one addition, the rest is context', () => {
    expect(diff('a\nb\nc\n', 'a\nB\nc\n')).toEqual([
      { op: ' ', text: 'a' },
      { op: '-', text: 'b' },
      { op: '+', text: 'B' },
      { op: ' ', text: 'c' },
    ])
  })
  test('an insert in the middle keeps the lines around it', () => {
    expect(diff('a\nb\nc\nd', 'a\nb\nnew\nc\nd').filter(o => o.op !== ' ')).toEqual([{ op: '+', text: 'new' }])
  })
  test('two texts too long for an exact diff still come out whole', () => {
    const ops = diff(text(600, ' old'), text(600, ' new'))
    expect(ops.filter(o => o.op === '-').length).toBe(600)
    expect(ops.filter(o => o.op === '+').length).toBe(600)
  })
  test('a small change to a long file is found', () => {
    const before = text(5000)
    const ops = diff(before, before.replace('line 2500\n', 'line 2500 changed\n'))
    expect(ops.filter(o => o.op !== ' ')).toEqual([
      { op: '-', text: 'line 2500' },
      { op: '+', text: 'line 2500 changed' },
    ])
  })
})

describe('hunks', () => {
  test('a hunk has two lines of context and the real line numbers', () => {
    const before = text(10)
    const made = hunks(diff(before, before.replace('line 6', 'line six')))
    expect(made.text).toBe(['@@ -4,5 +4,5 @@', ' line 4', ' line 5', '-line 6', '+line six', ' line 7', ' line 8'].join('\n'))
    expect([made.added, made.removed, made.cut]).toEqual([1, 1, 0])
  })
  test('changes far apart are separate hunks', () => {
    const before = text(30)
    const made = hunks(diff(before, before.replace('line 3\n', 'line three\n').replace('line 25\n', 'line twenty-five\n')))
    expect(made.text.split('\n').filter(l => l.startsWith('@@'))).toEqual(['@@ -1,5 +1,5 @@', '@@ -23,5 +23,5 @@'])
  })
  test('a new file starts at line 0 on the old side', () => {
    expect(hunks(diff('', 'a\nb\n')).text).toBe('@@ -0,0 +1,2 @@\n+a\n+b')
  })
  test('a file emptied ends at line 0 on the new side', () => {
    expect(hunks(diff('a\n', '')).text).toBe('@@ -1,1 +0,0 @@\n-a')
  })
  test('no change, no hunk', () => {
    expect(hunks(diff('a\nb', 'a\nb'))).toEqual({ text: '', added: 0, removed: 0, cut: 0 })
  })
  test('a long diff is cut on a line, and its header still matches its body', () => {
    const made = hunks(diff('', text(500)))
    const body = made.text.split('\n')
    expect(body[0]).toBe(`@@ -0,0 +1,${MAX_LINES} @@`)
    expect(body.length).toBe(MAX_LINES + 1)
    expect([made.added, made.cut]).toEqual([500, 500 - MAX_LINES])
  })
  test('control characters the Code element refuses are dropped', () => {
    expect(hunks(diff('', 'a\u001b[31mb\tc\rd')).text).toBe('@@ -0,0 +1,1 @@\n+a[31mb\tcd')
  })
})

describe('step', () => {
  test('applied works out the file after an Edit call', () => {
    expect(applied('a $1 a', 'a', '$&', false)).toBe('$& $1 a') // the new text is literal, never a pattern
    expect(applied('a b a', 'a', 'c', true)).toBe('c b c')
  })
  test('a step carries the counts and the hunks', () => {
    expect(step('Write', 'src/a.ts', 'new file', '', 'x\n')).toEqual({
      tool: 'Write',
      file: 'src/a.ts',
      note: 'new file',
      added: 1,
      removed: 0,
      cut: 0,
      hunks: '@@ -0,0 +1,1 @@\n+x',
    })
  })
  test('relative shortens a path under the session folder, in both path styles', () => {
    expect(relative('Z:\\repo', 'Z:\\repo\\src\\a.ts')).toBe('src/a.ts')
    expect(relative('Z:/repo/', 'z:/repo/src/a.ts')).toBe('src/a.ts')
    expect(relative('Z:/repo', 'Z:/repo-two/a.ts')).toBe('Z:/repo-two/a.ts')
  })
  test('head keeps the first rows', () => {
    expect(head('a\nb\nc', 2)).toBe('a\nb')
  })
})
