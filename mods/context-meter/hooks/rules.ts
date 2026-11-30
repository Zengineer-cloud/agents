// Pure logic for context-meter: number formats, the bar, the marks and the handoff's texts.

export type Reading = { tokens: number; window: number; percent: number }

export const compact = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`

export const signed = (n: number) => `${n >= 0 ? '+' : '−'}${compact(Math.abs(n))}`

// A bar of `cells` cells filled to `part / whole`; a sliver still shows one cell.
export function gauge(part: number, whole: number, cells: number): { filled: string; empty: string } {
  const ratio = whole > 0 ? Math.min(part / whole, 1) : 0
  const n = part > 0 ? Math.max(1, Math.round(ratio * cells)) : 0
  return { filled: '█'.repeat(n), empty: '░'.repeat(cells - n) }
}

// Context quality, not capacity. The 2025-2026 long-context results tie the drop
// to token counts more than to a share of the window: on 1M models recall bends
// near 128k-256k, code repair and multi-step work sooner. Each mark is the
// smaller of a token count and a share of the window, so 200k windows warn early
// too. Set a little above the measured knee: no results exist yet for the 5.x
// models. The sources are in docs/long-context-research.md.
export const TIERS = {
  fading: { tokens: 200_000, share: 0.35 },
  // The dumb zone, where the Handoff button turns solid: a doc, a fresh
  // context, the doc read back, each time the person asks for it, never alone.
  dumb: { tokens: 350_000, share: 0.5 },
} as const

export type Marks = { fading: number; dumb: number }

export function marks(window: number): Marks {
  const dumb = Math.min(TIERS.dumb.tokens, Math.round(window * TIERS.dumb.share))
  return { fading: Math.min(TIERS.fading.tokens, Math.round(window * TIERS.fading.share), dumb), dumb }
}

// 0 under the fading mark, 1 fading, 2 dumb zone (the handoff).
export const stageOf = (tokens: number, m: Marks) => (tokens >= m.dumb ? 2 : tokens >= m.fading ? 1 : 0)

export const contextLevel = (tokens: number, m: Marks) =>
  tokens >= m.dumb ? 'error' : tokens >= m.fading ? 'warning' : 'success'

export type Zone = 'sharp' | 'quality fading' | 'dumb zone'

export const zoneName = (tokens: number, m: Marks): Zone =>
  tokens >= m.dumb ? 'dumb zone' : tokens >= m.fading ? 'quality fading' : 'sharp'

// Growth of the last turn; a negative value is a compaction.
export const lastDelta = (h: readonly number[]) => (h.length >= 2 ? h[h.length - 1]! - h[h.length - 2]! : undefined)

// Mean growth over the last few turns that grew; drops (compactions) are left out.
export function averageGrowth(h: readonly number[], turns = 5): number | undefined {
  const deltas: number[] = []
  for (let i = h.length - 1; i > 0 && deltas.length < turns; i--) {
    const d = h[i]! - h[i - 1]!
    if (d > 0) deltas.push(d)
  }
  return deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : undefined
}

// Turns of average growth until `limit` (the dumb-zone mark).
export function turnsLeft(tokens: number, limit: number, growth: number | undefined): number | undefined {
  if (growth === undefined || growth <= 0) return undefined
  return Math.max(0, Math.floor((limit - tokens) / growth))
}

// ── the rate limits ───────────────────────────────────────────────────────────

export type Limit = { kind: string; percent: number; resetsAt?: string }

// `five_hour` is `5h`, `seven_day` is `7d`, `spend_limit` is `spend`. A kind this
// file does not know keeps its own words, so a new window still shows.
export const limitName = (kind: string) =>
  kind
    .replace(/^five_hour/, '5h')
    .replace(/^seven_day/, '7d')
    .replace(/^spend_limit$/, 'spend')
    .replace(/_/g, ' ')

// "in 2h 10m" for a reset within a day, else the weekday.
export function resetIn(iso: string | undefined, now: number): string | undefined {
  if (iso === undefined) return undefined
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return undefined
  const mins = Math.max(0, Math.round((at - now) / 60_000))
  if (mins < 60) return `in ${mins}m`
  if (mins < 24 * 60) return `in ${Math.floor(mins / 60)}h ${mins % 60}m`
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(at).getDay()]
}

// One limit as the band shows it. The engine's figure only moves on a response,
// so a window whose reset time has passed still carries the old percent while
// the session sits idle: show it as a fresh window until the next reading.
export function limitRow(l: Limit, now: number): { name: string; percent: number; reset?: string } {
  const name = limitName(l.kind)
  const at = l.resetsAt === undefined ? NaN : Date.parse(l.resetsAt)
  if (!Number.isNaN(at) && at <= now) return { name, percent: 0, reset: 'reset just now' }
  const percent = Math.round(l.percent)
  const reset = resetIn(l.resetsAt, now)
  return reset === undefined ? { name, percent } : { name, percent, reset: `resets ${reset}` }
}

// A limit's color: it only matters close to the cap.
export const limitLevel = (percent: number) => (percent >= 90 ? 'error' : percent >= 75 ? 'warning' : undefined)

// ── the bar ───────────────────────────────────────────────────────────────────

// Every figure and name on the band is real text, which the surface sizes,
// wraps and reads aloud. The image holds only the bar, so it has no text to
// blur when scaled (WCAG 1.4.9). The bar colors keep 3:1 against light and dark
// app backgrounds (WCAG 1.4.11); tests/rules.test.ts checks each one. The bar's
// meaning never rests on its color: the zone has a word and a shape, and the
// bar has its figure beside it.
export const PALETTE = {
  light: { ok: '#1a7f37', warn: '#9a6700', bad: '#cf222e', edge: '#6e7781' },
  dark: { ok: '#3fb950', warn: '#d29922', bad: '#f85149', edge: '#8b949e' },
} as const

export type Tone = 'ok' | 'warn' | 'bad'

const TONES = { success: 'ok', warning: 'warn', error: 'bad' } as const
export const toneOf = (l: 'success' | 'warning' | 'error'): Tone => TONES[l]

// A shape per zone, so the zone reads without its color.
const GLYPHS: Record<Zone, string> = { sharp: '●', 'quality fading': '▲', 'dumb zone': '■' }
export const zoneGlyph = (zone: Zone) => GLYPHS[zone]

export type Bar = {
  // 0 to 1; a value above 0 always draws a sliver.
  ratio: number
  tone: Tone
  width: number
  // Marks along the bar, each 0 to 1 (the two quality marks).
  ticks?: readonly number[]
}

const BAR = { h: 12, y: 3, track: 6 } as const

// One thin bar on an outlined track. No text: the caller draws the figures.
export function barSvg(b: Bar): string {
  const W = b.width
  const { h: H, y, track } = BAR
  const ratio = Math.max(0, Math.min(b.ratio, 1))
  const filled = ratio > 0 ? Math.max(2, (W - 2) * ratio) : 0
  const fill = filled === 0 ? '' : `<rect x="1" y="${y}" width="${filled.toFixed(1)}" height="${track}" rx="2" class="${b.tone}"/>`
  const ticks = (b.ticks ?? []).map(t => {
    const x = 1 + (W - 2) * Math.max(0, Math.min(t, 1))
    return `<line x1="${x.toFixed(1)}" y1="0" x2="${x.toFixed(1)}" y2="${H}" stroke-width="1.5" class="tick"/>`
  })
  const css = (p: (typeof PALETTE)['light' | 'dark']) =>
    `.ok{fill:${p.ok}}.warn{fill:${p.warn}}.bad{fill:${p.bad}}.track{fill:none;stroke:${p.edge}}.tick{stroke:${p.edge}}`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<style>${css(PALETTE.light)}@media (prefers-color-scheme: dark){${css(PALETTE.dark)}}</style>` +
    fill +
    `<rect x="0.5" y="${y - 0.5}" width="${W - 1}" height="${track + 1}" rx="2.5" stroke-width="1" class="track"/>` +
    ticks.join('') +
    `</svg>`
  )
}

// ── the toasts ────────────────────────────────────────────────────────────────

// The highest stage newly reached (1 fading, 2 dumb zone), or undefined. A drop
// (after a compaction) re-arms the stages above the new reading.
export function crossed(stage: number, warned: number): { level?: number; warned: number } {
  if (stage > warned) return { level: stage, warned: stage }
  return { warned: Math.min(warned, stage) }
}

export function warning(stage: number, r: Reading, m: Marks): string {
  const fill = `Context holds ${compact(r.tokens)} (${r.percent}% of ${compact(r.window)}).`
  if (stage >= 2)
    return `${fill} Past ${compact(m.dumb)} is the dumb zone: recall and reasoning drop, and each turn costs more. Press Handoff (or type /handoff) at a good stopping point: Claude writes a state doc, the context is cleared, and Claude reads the doc back.`
  return `${fill} Past ${compact(m.fading)}, answer quality tends to slip. The dumb zone starts at ${compact(m.dumb)}; Handoff is yours to press.`
}

// ── the handoff ───────────────────────────────────────────────────────────────

export const HANDOFF_COMMAND = {
  name: 'handoff',
  description: 'Write a state doc, clear the context, read the doc back (context-meter).',
} as const

// Working notes in the repo, never committed (the folder ignores itself).
export const HANDOFF_DIR = '.claude/handoff'

// `2026-10-06-1000-abcdef12.md`: the time (UTC) keeps a retry from writing over
// a good doc from earlier the same day.
export function handoffPath(root: string, sessionId: string, now: number): string {
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const iso = new Date(now).toISOString()
  return `${base}/${HANDOFF_DIR}/${iso.slice(0, 10)}-${iso.slice(11, 16).replace(':', '')}-${sessionId.slice(0, 8)}.md`
}

export const handoffPrompt = (path: string, r: Reading) =>
  [
    `Context holds ${compact(r.tokens)} tokens. Before this context is cleared, write a handoff doc to ${path} with the Write tool (replace the file if it exists).`,
    'Write it for a fresh session that has none of this conversation. Use these sections:',
    '1. Goal: what the user wants, in their words where it matters.',
    '2. Current state: what is done, what is in progress, the branch and uncommitted changes.',
    '3. Decisions: what was chosen and why, and what the user rejected.',
    '4. Key files: each path with one line on its role.',
    '5. Open problems: errors seen, approaches that failed, gotchas.',
    '6. Next steps: numbered, the very next action first.',
    'Keep it under 300 lines. Do not start new work. When it is written, reply with one line.',
  ].join('\n')

// For the fallback, when `/clear` is refused.
export const compactInstructions = (path: string) =>
  `A handoff doc for this session is at ${path}. Name that path in the summary as the source of truth for state and next steps. Keep the user's latest request and any question still open to them.`

export const readPrompt = (path: string, how: 'cleared' | 'compacted') =>
  [
    `The context was just ${how} for a handoff. Read the handoff doc at ${path}.`,
    'Check it against the repo: git status, and the files it names.',
    'Then say in a few lines what is stale or wrong, and what the next step is. Wait for me before you start it.',
  ].join('\n')
