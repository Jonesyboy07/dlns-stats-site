import { describe, expect, it, vi } from "vitest";
import { fetchForMatch, isAbortError } from "./matchFetch";

const response = (body, { ok = true, status = 200 } = {}) => ({ ok, status, json: async () => body });

/** A fetch whose response the test releases by hand, to stage a slow request. */
function deferredFetch() {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const fetchImpl = vi.fn(() => pending);
  return { fetchImpl, release: (body) => release(response(body)) };
}

describe("fetchForMatch", () => {
  it("returns the body for the match it was asked for", async () => {
    const fetchImpl = vi.fn(async () => response({ available: true }));
    const controller = new AbortController();
    await expect(fetchForMatch("/db/matches/1/demo", controller.signal, fetchImpl)).resolves.toEqual({
      ok: true,
      status: 200,
      data: { available: true },
    });
    expect(fetchImpl).toHaveBeenCalledWith("/db/matches/1/demo", { signal: controller.signal });
  });

  it("reports a non-2xx response without reading it", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 404, json: vi.fn() }));
    const result = await fetchForMatch("/db/matches/1/demo", new AbortController().signal, fetchImpl);
    expect(result).toEqual({ ok: false, status: 404, data: null });
  });

  it("drops a slow response that arrives after the match changed", async () => {
    // Match A's request is slow; the reader moves to match B before it answers.
    const slowA = deferredFetch();
    const matchA = new AbortController();
    const requestA = fetchForMatch("/db/matches/A/demo", matchA.signal, slowA.fetchImpl);

    matchA.abort(); // the page's effect cleanup on switching to B
    const matchB = new AbortController();
    const requestB = fetchForMatch("/db/matches/B/demo", matchB.signal, async () => response({ match: "B" }));

    await expect(requestB).resolves.toMatchObject({ data: { match: "B" } });
    slowA.release({ match: "A" }); // A finally answers, after B
    const rejected = await requestA.catch((err) => err);
    expect(isAbortError(rejected)).toBe(true);
  });

  it("does not start a request for a match already left", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn();
    const rejected = await fetchForMatch("/db/matches/1/demo", controller.signal, fetchImpl).catch((err) => err);
    expect(isAbortError(rejected)).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("passes a real abort from fetch through as an AbortError", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(() => {
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    const rejected = await fetchForMatch("/x", controller.signal, fetchImpl).catch((err) => err);
    expect(isAbortError(rejected)).toBe(true);
  });

  it("lets a real network failure through as itself", async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    const rejected = await fetchForMatch("/x", new AbortController().signal, fetchImpl).catch((err) => err);
    expect(rejected).toBeInstanceOf(TypeError);
    expect(isAbortError(rejected)).toBe(false);
  });
});
