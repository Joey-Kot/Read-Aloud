export interface Player {
  play(): Promise<void>
  pause(): void
  dispose(): void
}
export type Phase = 'loading' | 'playing' | 'paused' | 'stopped' | 'ended' | 'error'
interface Slot<T> {
  controller: AbortController
  result?: { item: T } | { error: unknown }
}
export interface Output<T> {
  request(index: number, signal: AbortSignal): Promise<T>
  create(item: T, end: () => void, fail: (error: unknown) => void): Player
  display(index: number, phase: Phase, error?: unknown): void
}

// The cursor advances only on playback end or a user action. Finishing a
// request releases a concurrency slot, never extends the prefetch window.
export class Playback<T> {
  private slots = new Map<number, Slot<T>>()
  private playing?: Player
  private playAttempt = 0
  private running = 0
  private cursor = 0
  private phase: Phase = 'stopped'
  constructor(
    readonly length: number,
    private ahead: number,
    private concurrency: number,
    private out: Output<T>,
  ) {}
  get index() {
    return this.cursor
  }
  get status() {
    return this.phase
  }

  private set(phase: Phase, error?: unknown) {
    this.phase = phase
    this.out.display(this.cursor, phase, error)
  }
  private clear(keepWindow = false) {
    const old = this.playing
    this.playing = undefined
    old?.dispose()
    for (const [i, slot] of this.slots) {
      if (keepWindow && i >= this.cursor && i <= this.cursor + this.ahead) continue
      this.slots.delete(i)
      slot.controller.abort()
    }
  }
  private fail(e: unknown) {
    this.clear()
    this.set('error', e)
  }
  stop() {
    this.clear()
    this.cursor = 0
    this.set('stopped')
  }
  seek(i: number) {
    if (i < 0 || i >= this.length) return
    this.cursor = i
    this.clear(true)
    this.set('loading')
    this.pump()
  }
  toggle() {
    if (this.phase === 'paused') {
      if (this.playing) this.resume(this.playing)
      else {
        this.set('loading')
        this.pump()
      }
    } else if (this.phase === 'loading' || this.phase === 'playing') {
      this.set('paused')
      this.playing?.pause()
    } else this.seek(this.phase === 'ended' ? 0 : this.cursor)
  }
  private resume(player: Player) {
    this.set('loading')
    const attempt = ++this.playAttempt
    void player.play().then(
      () => {
        if (attempt === this.playAttempt && player === this.playing && this.phase === 'loading')
          this.set('playing')
      },
      (error) => {
        if (attempt === this.playAttempt && player === this.playing && this.phase !== 'paused')
          this.fail(error)
      },
    )
  }
  private start(item: T) {
    try {
      const player: Player = this.out.create(
        item,
        () => {
          if (this.playing !== player) return
          if (this.phase === 'paused' && this.cursor + 1 < this.length) {
            this.cursor++
            this.clear(true)
            this.set('paused')
          } else if (this.cursor + 1 < this.length) this.seek(this.cursor + 1)
          else {
            this.clear()
            this.set('ended')
          }
        },
        (e) => {
          if (this.playing === player) this.fail(e)
        },
      )
      this.playing = player
      this.resume(player)
    } catch (e) {
      this.fail(e)
    }
  }
  private async fetch(i: number, entry: Slot<T>) {
    this.running++
    try {
      entry.result = { item: await this.out.request(i, entry.controller.signal) }
    } catch (error) {
      entry.result = { error }
    } finally {
      this.running--
      this.pump()
    }
  }
  private pump() {
    if (this.phase !== 'loading' && this.phase !== 'playing') return
    const current = this.slots.get(this.cursor)?.result
    if (current && !this.playing) {
      if ('error' in current) return this.fail(current.error)
      this.start(current.item)
      if (!this.playing) return
    }
    for (
      let i = this.cursor;
      i < Math.min(this.length, this.cursor + 1 + this.ahead) && this.running < this.concurrency;
      i++
    ) {
      if (this.slots.has(i)) continue
      const entry = { controller: new AbortController() }
      this.slots.set(i, entry)
      void this.fetch(i, entry)
    }
  }
}
