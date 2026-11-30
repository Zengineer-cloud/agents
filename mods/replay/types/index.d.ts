// One recorded edit: the file, the tool that made it, and its diff as
// unified-diff hunks. `cut` counts the diff lines past the cap, which are not kept.
export type Step = {
  tool: 'Edit' | 'Write'
  file: string
  note: string
  added: number
  removed: number
  cut: number
  hunks: string
}

// The last turn's edits and where the viewer stands in them. `isFresh` is true
// from the end of that turn to the start of the next: the hint shows only then.
// `inBand` is true when no surface placed the pane and the band draws the step.
export type View = {
  steps: Step[]
  index: number
  isOpen: boolean
  inBand: boolean
  isFresh: boolean
}

declare module 'claude-code' {
  interface PluginState {
    replay: {
      view: View
    }
  }
}
