import { describe, expect, test } from 'claude-code/testing'

import {
  PALETTE,
  averageGrowth,
  barSvg,
  compact,
  compactInstructions,
  contextLevel,
  crossed,
  gauge,
  handoffPath,
  handoffPrompt,
  lastDelta,
  limitLevel,
  limitName,
  limitRow,
  marks,
  readPrompt,
  resetIn,
  signed,
  stageOf,
  turnsLeft,
  warning,
  zoneGlyph,
  zoneName,
} from '../hooks/rules'

test('the bar is an image with no text: a fill, an outlined track and ticks', () => {
  const svg = barSvg({ ratio: 0.52, tone: 'warn', width: 260, ticks: [0.35, 0.5] })
  expect(svg.startsWith('<svg')).toBe(true)
  expect(svg).toContain('width="260" height="12"')
  // No text in the image: the figures are real text beside it.
  expect(svg).not.toContain('<text')
  expect(svg).not.toContain('<title>')
  expect(svg).toContain('class="warn"')
  expect(svg).toContain('class="track"')
  expect(svg.split('class="tick"').length - 1).toBe(2)
  // Both color schemes are in the image.
  expect(svg).toContain('prefers-color-scheme: dark')
  // An empty bar draws no fill; a sliver still shows.
  expect(barSvg({ ratio: 0, tone: 'ok', width: 64 })).not.toContain('class="ok"')
  expect(barSvg({ ratio: 0.001, tone: 'ok', width: 64 })).toContain('width="2.0"')
})

test('every bar color keeps 3:1 against light and dark app backgrounds (WCAG 1.4.11)', () => {
  const channel = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const luminance = (hex: string) => {
    const [red, green, blue] = [1, 3, 5].map(i => channel(parseInt(hex.slice(i, i + 2), 16) / 255))
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!
  }
  const contrast = (x: string, y: string) => {
    const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p)
    return (hi! + 0.05) / (lo! + 0.05)
  }
  const backgrounds = {
    light: ['#ffffff', '#faf9f5', '#f0eee6'],
    dark: ['#0d1117', '#1f1e1d', '#262624', '#30302e'],
  }
  for (const scheme of ['light', 'dark'] as const)
    for (const color of Object.values(PALETTE[scheme]))
      for (const background of backgrounds[scheme]) expect(contrast(color, background)).toBeGreaterThanOrEqual(3)
})

test('each zone has its own shape, so it reads without color', () => {
  const shapes = (['sharp', 'quality fading', 'dumb zone'] as const).map(zoneGlyph)
  expect(new Set(shapes).size).toBe(3)
})

describe('marks', () => {
  test('a 1M window warns at 200k and offers the handoff at 350k', () => {
    expect(marks(1_000_000)).toEqual({ fading: 200_000, dumb: 350_000 })
  })
  test('a 200k window warns at a share of it instead', () => {
    expect(marks(200_000)).toEqual({ fading: 70_000, dumb: 100_000 })
  })
  test('the zone follows tokens, not capacity', () => {
    const m = marks(1_000_000)
    expect([100_000, 200_000, 349_000, 350_000, 900_000].map(t => zoneName(t, m))).toEqual([
      'sharp',
      'quality fading',
      'quality fading',
      'dumb zone',
      'dumb zone',
    ])
    expect([100_000, 250_000, 400_000].map(t => contextLevel(t, m))).toEqual(['success', 'warning', 'error'])
    expect([100_000, 250_000, 400_000].map(t => stageOf(t, m))).toEqual([0, 1, 2])
  })
})

describe('handoff', () => {
  const now = Date.parse('2026-10-06T10:00:00Z')
  test('the doc lives in the repo, under a folder git ignores', () => {
    expect(handoffPath('Z:\\repo\\', 'abcdef1234567890', now)).toBe('Z:/repo/.claude/handoff/2026-10-06-1000-abcdef12.md')
  })
  test('each prompt names the doc', () => {
    const path = 'Z:/repo/.claude/handoff/x.md'
    expect(handoffPrompt(path, { tokens: 500_000, window: 1_000_000, percent: 50 })).toContain(`write a handoff doc to ${path}`)
    expect(handoffPrompt(path, { tokens: 500_000, window: 1_000_000, percent: 50 })).toContain('Next steps')
    expect(compactInstructions(path)).toContain(path)
    expect(readPrompt(path, 'cleared')).toContain(`just cleared for a handoff. Read the handoff doc at ${path}`)
    expect(readPrompt(path, 'compacted')).toContain('just compacted')
  })
})

describe('estimates', () => {
  test('a compaction shows as a drop', () => {
    expect(signed(lastDelta([180_000, 40_000])!)).toBe('−140k')
  })
  test('average growth skips compactions', () => {
    expect(averageGrowth([100, 110, 30, 50])).toBe(15)
    expect(averageGrowth([100])).toBeUndefined()
  })
  test('turns left counts whole turns to the limit', () => {
    expect(turnsLeft(100_000, 167_000, 6_000)).toBe(11)
    expect(turnsLeft(100_000, 167_000, undefined)).toBeUndefined()
  })
  test('a sliver of use still shows one cell', () => {
    expect(gauge(100, 200_000, 10)).toEqual({ filled: '█', empty: '░'.repeat(9) })
  })
})

describe('limits', () => {
  const now = Date.parse('2026-10-06T10:00:00Z')
  test('a known window gets a short name, an unknown one keeps its words', () => {
    expect(limitName('five_hour')).toBe('5h')
    expect(limitName('seven_day')).toBe('7d')
    expect(limitName('spend_limit')).toBe('spend')
    expect(limitName('seven_day_fable')).toBe('7d fable')
    expect(limitName('monthly')).toBe('monthly')
  })
  test('a reset within a day reads as hours and minutes', () => {
    expect(resetIn('2026-10-06T12:10:00Z', now)).toBe('in 2h 10m')
    expect(resetIn('2026-10-06T10:20:00Z', now)).toBe('in 20m')
    expect(resetIn(undefined, now)).toBeUndefined()
    expect(resetIn('not a date', now)).toBeUndefined()
  })
  test('a limit whose reset time has passed reads as a fresh window', () => {
    expect(limitRow({ kind: 'five_hour', percent: 60, resetsAt: '2026-10-06T09:59:00Z' }, now)).toEqual({
      name: '5h',
      percent: 0,
      reset: 'reset just now',
    })
    expect(limitRow({ kind: 'five_hour', percent: 41.6, resetsAt: '2026-10-06T10:20:00Z' }, now)).toEqual({
      name: '5h',
      percent: 42,
      reset: 'resets in 20m',
    })
    expect(limitRow({ kind: 'seven_day', percent: 57 }, now)).toEqual({ name: '7d', percent: 57 })
  })
  test('a limit takes a color only close to the cap', () => {
    expect(limitLevel(74)).toBeUndefined()
    expect(limitLevel(75)).toBe('warning')
    expect(limitLevel(90)).toBe('error')
  })
})

describe('warnings', () => {
  test('each stage warns once: fading, then the dumb zone', () => {
    let s = crossed(0, 0)
    expect(s.level).toBeUndefined()
    s = crossed(1, s.warned)
    expect(s.level).toBe(1)
    s = crossed(1, s.warned)
    expect(s.level).toBeUndefined()
    s = crossed(2, s.warned)
    expect(s.level).toBe(2)
    expect(crossed(2, s.warned).level).toBeUndefined()
  })
  test('a drop after a compaction re-arms the stages', () => {
    let s = crossed(2, 0)
    s = crossed(0, s.warned)
    expect(s.warned).toBe(0)
    expect(crossed(1, s.warned).level).toBe(1)
  })
  test('each text names the step to take', () => {
    const m = marks(1_000_000)
    const r = (tokens: number) => ({ tokens, window: 1_000_000, percent: tokens / 10_000 })
    expect(warning(1, r(210_000), m)).toContain('Past 200k, answer quality tends to slip. The dumb zone starts at 350k; Handoff is yours to press.')
    expect(warning(2, r(360_000), m)).toContain('dumb zone')
    expect(warning(2, r(360_000), m)).toContain('Claude writes a state doc, the context is cleared')
  })
})

test('number formats', () => {
  expect(compact(950)).toBe('950')
  expect(compact(12_345)).toBe('12k')
  expect(compact(1_000_000)).toBe('1.0M')
})
