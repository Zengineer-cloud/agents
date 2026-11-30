export type Meter = {
  tokens: number
  // The model's full window; the meter's percent is a share of it.
  window: number
  percent: number
  // Tokens after each main-loop turn, newest last.
  history: number[]
  // The rate-limit windows of the last reading; empty off a subscription.
  // Optional: a meter kept from before this field has none.
  limits?: { kind: string; percent: number; resetsAt?: string }[]
}

// A handoff in progress: queued for the end of the turn, the doc being written,
// the context being cleared, then the doc read back. `/clear` starts a new
// session with empty state, so the read-back step sets its phase afresh.
export type Handoff = {
  phase: 'queued' | 'writing' | 'clearing' | 'reading'
  path?: string
  // When the doc was asked for; a doc older than this is stale.
  since?: number
  // Turns ended while waiting for the doc; it gives up after two.
  waited?: number
}

declare module 'claude-code' {
  interface PluginState {
    'context-meter': {
      meter: Meter | null
      warned: number
      handoff: Handoff | null
    }
  }
}
