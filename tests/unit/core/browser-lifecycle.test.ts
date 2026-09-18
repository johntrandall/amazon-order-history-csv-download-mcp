import {
  isBrowserGoneError,
  createBrowserLock,
} from "../../../src/core/browser/lifecycle";

describe("isBrowserGoneError", () => {
  it("recognises the exact failure that wedged both daemons 2026-09-17", () => {
    // Verbatim from the live MCP response.
    const observed = new Error(
      "browserContext.newPage: Target page, context or browser has been closed",
    );
    expect(isBrowserGoneError(observed)).toBe(true);
  });

  it.each([
    "Target page, context or browser has been closed",
    "Browser has been closed",
    "Target closed",
    "Protocol error (Target.createTarget): Target closed",
  ])("recognises %s", (message) => {
    expect(isBrowserGoneError(new Error(message))).toBe(true);
  });

  it("accepts non-Error throwables", () => {
    expect(isBrowserGoneError("Target closed")).toBe(true);
  });

  it("does NOT swallow ordinary page failures", () => {
    // These must propagate — retrying them against a fresh browser would hide
    // real extraction bugs behind a silent relaunch.
    expect(isBrowserGoneError(new Error("Timeout 30000ms exceeded"))).toBe(
      false,
    );
    expect(
      isBrowserGoneError(new Error("strict mode violation: locator resolved")),
    ).toBe(false);
    expect(isBrowserGoneError(new Error("net::ERR_CONNECTION_RESET"))).toBe(
      false,
    );
  });
});

describe("createBrowserLock", () => {
  it("never runs two calls concurrently", async () => {
    const withLock = createBrowserLock();
    let active = 0;
    let maxActive = 0;

    const task = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    };

    await Promise.all(Array.from({ length: 10 }, () => withLock(task)));

    // This is the 2026-09-16 CSV-corruption bug, asserted: overlap must be 1.
    expect(maxActive).toBe(1);
    expect(active).toBe(0);
  });

  it("preserves submission order", async () => {
    const withLock = createBrowserLock();
    const order: number[] = [];

    await Promise.all(
      [0, 1, 2, 3, 4].map((n) =>
        withLock(async () => {
          // Later submissions sleep less — without the lock they would finish
          // out of order.
          await new Promise((resolve) => setTimeout(resolve, 10 - n * 2));
          order.push(n);
        }),
      ),
    );

    expect(order).toEqual([0, 1, 2, 3, 4]);
  });

  it("returns each caller its own resolved value", async () => {
    const withLock = createBrowserLock();
    const results = await Promise.all(
      ["a", "b", "c"].map((v) => withLock(async () => v)),
    );
    expect(results).toEqual(["a", "b", "c"]);
  });

  it("propagates a rejection to its own caller only", async () => {
    const withLock = createBrowserLock();
    const boom = withLock(async () => {
      throw new Error("boom");
    });
    await expect(boom).rejects.toThrow("boom");
  });

  it("does not let a failed call poison the queue", async () => {
    const withLock = createBrowserLock();
    const ran: string[] = [];

    const failing = withLock(async () => {
      ran.push("failing");
      throw new Error("boom");
    });
    const following = withLock(async () => {
      ran.push("following");
      return "ok";
    });

    await expect(failing).rejects.toThrow("boom");
    await expect(following).resolves.toBe("ok");
    expect(ran).toEqual(["failing", "following"]);
  });

  it("isolates separate lock instances", async () => {
    const lockA = createBrowserLock();
    const lockB = createBrowserLock();
    let concurrent = 0;
    let maxConcurrent = 0;

    const task = async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 5));
      concurrent -= 1;
    };

    await Promise.all([lockA(task), lockB(task)]);
    expect(maxConcurrent).toBe(2);
  });
});
