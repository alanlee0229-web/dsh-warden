// ============================================================
// DSH Warden — Runtime Timer
// V01-T02 — DSH Runtime Adapter
// ============================================================

/**
 * Opaque timer handle. Implementation-specific.
 */
export interface TimerHandle {
  readonly _brand: unique symbol;
}

/**
 * Injectable timer interface for queue timeout management.
 * Tests use a fake timer; production uses real setTimeout/clearTimeout.
 */
export interface Timer {
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

/**
 * Real timer backed by global setTimeout / clearTimeout.
 */
class RealTimerHandle implements TimerHandle {
  readonly _brand!: unique symbol;
  constructor(public readonly id: ReturnType<typeof setTimeout>) {}
}

export const realTimer: Timer = {
  setTimeout(callback: () => void, ms: number): TimerHandle {
    const id = setTimeout(callback, ms);
    return new RealTimerHandle(id);
  },
  clearTimeout(handle: TimerHandle): void {
    const real = handle as RealTimerHandle;
    clearTimeout(real.id);
  },
};

/**
 * Fake timer for deterministic tests. Time advances only when
 * `advance(ms)` is called.
 */
export class FakeTimer implements Timer {
  private nextId = 0;
  private entries: Array<{
    id: number;
    fireAt: number;
    callback: () => void;
  }> = [];
  private currentTime = 0;

  setTimeout(callback: () => void, ms: number): TimerHandle {
    const id = ++this.nextId;
    this.entries.push({
      id,
      fireAt: this.currentTime + ms,
      callback,
    });
    return { _brand: undefined as unknown as unique symbol, id } as FakeTimerHandle;
  }

  clearTimeout(handle: TimerHandle): void {
    const fake = handle as FakeTimerHandle;
    this.entries = this.entries.filter((e) => e.id !== fake.id);
  }

  /**
   * Advance the fake clock and fire all timers whose deadlines
   * fall within the advanced range.
   */
  advance(ms: number): void {
    const target = this.currentTime + ms;
    // Collect entries that should fire, sorted by fireAt
    const toFire = this.entries
      .filter((e) => e.fireAt <= target)
      .sort((a, b) => a.fireAt - b.fireAt);

    // Remove fired entries
    this.entries = this.entries.filter((e) => e.fireAt > target);

    this.currentTime = target;

    for (const entry of toFire) {
      entry.callback();
    }
  }

  get now(): number {
    return this.currentTime;
  }
}

interface FakeTimerHandle extends TimerHandle {
  id: number;
}