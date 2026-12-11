export type BreakerState = 'closed' | 'open' | 'half-open';

export class CircuitOpenError extends Error {
  constructor(name: string) {
    super(`Circuit for ${name} is open`);
  }
}

/**
 * Circuit breaker: after `failureThreshold` consecutive failures, calls fail
 * fast for `resetTimeoutMs` instead of waiting on a dead service. Then one
 * trial call (half-open) decides whether to close the circuit again.
 *
 *   closed --(N failures)--> open --(timeout)--> half-open --(success)--> closed
 *                                                    \--(failure)--> open
 */
export class CircuitBreaker {
  private state: BreakerState = 'closed';
  private failures = 0;
  private openedAt = 0;

  constructor(
    readonly name: string,
    private readonly options: { failureThreshold?: number; resetTimeoutMs?: number; now?: () => number } = {},
  ) {}

  private get threshold() {
    return this.options.failureThreshold ?? 3;
  }
  private get resetTimeout() {
    return this.options.resetTimeoutMs ?? 10_000;
  }
  private now() {
    return (this.options.now ?? Date.now)();
  }

  getState(): BreakerState {
    if (this.state === 'open' && this.now() - this.openedAt >= this.resetTimeout) {
      this.state = 'half-open';
    }
    return this.state;
  }

  async call<T>(fn: () => Promise<T>): Promise<T> {
    if (this.getState() === 'open') throw new CircuitOpenError(this.name);
    try {
      const result = await fn();
      this.failures = 0;
      this.state = 'closed';
      return result;
    } catch (err) {
      this.failures++;
      if (this.state === 'half-open' || this.failures >= this.threshold) {
        this.state = 'open';
        this.openedAt = this.now();
      }
      throw err;
    }
  }
}
