// One entry of the session's task list, as the task tools last left it.
export type Task = {
  id: string
  subject: string
  status: 'pending' | 'in_progress' | 'completed'
}

// One subagent or teammate. `endedAt` is set when it is first seen not running,
// and `doing` is its latest progress summary, in the model's own words.
export type Agent = {
  id: string
  name: string
  model: string
  status: 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'
  doing: string
  startedAt: number
  endedAt?: number
  tokens: number
  window?: number
}

// The newest factory spec that is not done: its folder, its stage and the
// checkboxes of its tasks.md.
export type Factory = {
  slug: string
  stage: string
  done: number
  total: number
}

// Where the list is drawn. `inBand` is true when no surface placed the pane.
export type Shown = {
  isOpen: boolean
  inBand: boolean
}

declare module 'claude-code' {
  interface PluginState {
    progress: {
      tasks: Task[]
      agents: Agent[]
      factory: Factory | null
      now: number
      shown: Shown
    }
  }
}
