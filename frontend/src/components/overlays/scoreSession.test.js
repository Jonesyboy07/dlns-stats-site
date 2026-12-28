import { afterEach, describe, expect, it, vi } from "vitest";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("score editor sessions", () => {
  it("generates and persists a UUID and restores the same score draft", async () => {
    const items = new Map();
    vi.stubGlobal("window", { localStorage: { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value), removeItem: (key) => items.delete(key) } });
    const session = await import("./scoreSession");
    const id = session.scoreSession();
    expect(id).toMatch(UUID);
    expect(session.scoreSession()).toBe(id);
    const draft = { uuid: session.newScoreUuid(), token: "q123456789012345", config: { mode: "score", scoreA: 2 } };
    session.writeScoreDraft(draft);
    expect(session.readScoreDraft()).toEqual(draft);
    session.writeStudioMode("score");
    expect(session.readStudioMode()).toBe("score");
    expect(session.scoreHeaders(id)["X-Overlay-Session"]).toBe(id);
    session.writeScoreDraft(null);
    expect(session.readScoreDraft()).toBeNull();
  });
});
