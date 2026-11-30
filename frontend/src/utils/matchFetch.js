/**
 * Requests for the match a page is showing, which must never land on another match.
 *
 * The match page is reused when only the id in the URL changes ("next game"), so a
 * slow response for the match just left can arrive after the new match's and overwrite
 * it -- the previous game's souls, damage or roster on this one's timeline. Every
 * per-match request therefore carries the AbortSignal of the match it was made for,
 * and switching matches aborts it.
 *
 * Aborting rejects a pending `fetch`, but a response already read can still resolve, so
 * the signal is checked again once the body is in: either way an abandoned request ends
 * as an AbortError, which callers ignore (`isAbortError`) rather than report.
 */

/** True for the rejection an aborted request produces, which is not a real failure. */
export function isAbortError(err) {
  return err?.name === "AbortError";
}

function abortError() {
  // DOMException is global in browsers and in Node 17+.
  return new DOMException("The match changed before this response arrived", "AbortError");
}

/**
 * `fetch(url)` and its JSON body for the match `signal` belongs to.
 * Resolves to `{ ok, status, data }` (`data` is null for a non-2xx response); rejects
 * with an AbortError once `signal` has been aborted, however far the request got.
 */
export async function fetchForMatch(url, signal, fetchImpl = fetch) {
  if (signal?.aborted) throw abortError();
  const response = await fetchImpl(url, { signal });
  const data = response.ok ? await response.json() : null;
  if (signal?.aborted) throw abortError();
  return { ok: response.ok, status: response.status, data };
}
