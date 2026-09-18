/**
 * Browser lifecycle helpers: liveness classification and call serialisation.
 *
 * Extracted from index.ts so both behaviours are unit-testable — they exist to
 * prevent two failures that were observed in production, and a regression in
 * either is silent:
 *
 *  - a dead-but-cached browser handle wedging the server permanently
 *    (Verified 2026-09-17, both amazon-orders daemons)
 *  - concurrent callers interleaving on the single shared page and producing
 *    mixed-year / partial-page CSV exports (Observed 2026-09-16)
 */

/**
 * True when an error means "the browser went away" rather than "the page did
 * something unexpected".
 *
 * Playwright reports a dead browser, context, or page through a small family of
 * messages. All of them mean a cached handle is garbage and must be rebuilt;
 * none of them are retryable against the same handle.
 */
export function isBrowserGoneError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("Target page, context or browser has been closed") ||
    message.includes("Browser has been closed") ||
    message.includes("Target closed") ||
    message.includes("browserContext.newPage") ||
    message.includes("Protocol error") ||
    message.includes("has been closed")
  );
}

/** Runs `fn` once every previously-queued call has settled. */
export type BrowserLock = <T>(fn: () => Promise<T>) => Promise<T>;

/**
 * Create a serialising queue for work against a single shared browser.
 *
 * Guarantees:
 *  - calls run strictly in the order they were submitted
 *  - no two run concurrently, regardless of how many callers there are
 *  - a rejected call does not poison the queue; the next one still runs
 *  - the caller still receives its own value or rejection unchanged
 *
 * A factory rather than a module singleton so tests get isolated instances.
 */
export function createBrowserLock(): BrowserLock {
  let tail: Promise<void> = Promise.resolve();

  return <T>(fn: () => Promise<T>): Promise<T> => {
    const result = tail.then(fn);
    // The chain must never reject, or one failure would skip every queued call
    // behind it. `result` still carries the real outcome to this caller.
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
