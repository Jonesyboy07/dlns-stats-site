import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import { useEffect, useRef, useState } from "react";

const RESET_MS = 4000;

export const resolveReplayOpenUrl = (replay) => replay?.download_url || replay?.share_url;
export const shouldRetryReplayLookup = (response, data, attempt = 0) =>
  attempt === 0 &&
  response.status === 404 &&
  data?.found === false &&
  data?.cached === true;
export const resolveReplayLookupState = (response, data, { opened = false } = {}) => {
  const replay = data?.replay;
  const openUrl = resolveReplayOpenUrl(replay);

  if (response.ok && data?.ok && openUrl) {
    return {
      status: opened ? "opened" : "available",
      message: opened
        ? replay?.name
          ? `Started download for ${replay.name}`
          : "Started replay download"
        : replay?.name
          ? `Replay ready: ${replay.name}`
          : "Replay ready to download",
      openUrl,
    };
  }

  if (response.status === 404 || data?.found === false) {
    return {
      status: "notfound",
      message: data?.message || "No replay found for this match.",
      openUrl: "",
    };
  }

  if (response.status === 503) {
    return {
      status: "error",
      message: __dlnsSiteText("frontend_components.ReplayButton_Replay_storage_is_not_configured"),
      openUrl: "",
    };
  }

  return {
    status: "error",
    message: data?.message || `Replay lookup failed (HTTP ${response.status}).`,
    openUrl: "",
  };
};

/**
 * Looks up the replay for a match via /db/matches/<id>/replay and opens the
 * filebrowser download URL in a new tab. Shows lightweight inline feedback
 * while loading, and if the file isn't found / service isn't configured.
 */
export default function ReplayButton({ matchId, compact = false }) {
  const [state, setState] = useState({ status: "idle", message: "", openUrl: "" });
  const timerRef = useRef(null);
  const abortRef = useRef(null);
  const requestIdRef = useRef(0);

  useEffect(() => () => {
    clearTimeout(timerRef.current);
    abortRef.current?.abort();
  }, []);

  const resetSoon = (nextState) => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setState(nextState), RESET_MS);
  };

  const beginLookup = () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    return {
      controller,
      requestId: ++requestIdRef.current,
    };
  };

  const fetchReplayLookup = async (matchIdValue, { signal, retryOnMiss = false } = {}) => {
    const fetchOnce = async (retry = false) => {
      const query = retry ? "?retry=1" : "";
      const res = await fetch(`/db/matches/${matchIdValue}/replay${query}`, { signal });
      const data = await res.json().catch(() => null);
      return { res, data };
    };

    const initial = await fetchOnce(false);
    if (retryOnMiss && shouldRetryReplayLookup(initial.res, initial.data, 0)) {
      return fetchOnce(true);
    }
    return initial;
  };

  const lookupReplay = async ({ opened = false } = {}) => {
    const { controller, requestId } = beginLookup();
    try {
      // The background preload stays cheap; an explicit click forces a fresh
      // bounded lookup when the cached answer is "not found".
      const { res, data } = await fetchReplayLookup(matchId, {
        signal: controller.signal,
        retryOnMiss: opened,
      });
      const nextState = resolveReplayLookupState(res, data, { opened });

      if (requestId !== requestIdRef.current) {
        return;
      }

      if (opened && nextState.openUrl) {
        window.open(nextState.openUrl, "_blank", "noopener,noreferrer");
        const steadyState = { ...nextState, status: "available" };
        setState(nextState);
        resetSoon(steadyState);
      } else {
        setState(nextState);
      }
    } catch (error) {
      if (error?.name !== "AbortError" && requestId === requestIdRef.current) {
        setState({ status: "error", message: __dlnsSiteText("frontend_components.ReplayButton_Could_not_reach_the_replay_service_2"), openUrl: "" });
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  useEffect(() => {
    if (!matchId) {
      abortRef.current?.abort();
      setState({ status: "idle", message: "", openUrl: "" });
      return undefined;
    }

    const { controller, requestId } = beginLookup();
    setState({ status: "loading", message: "", openUrl: "" });

    (async () => {
      try {
        const { res, data } = await fetchReplayLookup(matchId, {
          signal: controller.signal,
          retryOnMiss: false,
        });
        if (requestId === requestIdRef.current) {
          setState(resolveReplayLookupState(res, data));
        }
      } catch (error) {
        if (error?.name !== "AbortError" && requestId === requestIdRef.current) {
          setState({ status: "error", message: __dlnsSiteText("frontend_components.ReplayButton_Could_not_reach_the_replay_service"), openUrl: "" });
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [matchId]);

  const handleClick = async () => {
    if (!matchId || state.status === "loading") return;
    if (state.openUrl) {
      window.open(state.openUrl, "_blank", "noopener,noreferrer");
      const openedState = { ...state, status: "opened" };
      setState(openedState);
      resetSoon({ ...state, status: "available" });
      return;
    }

    setState({ status: "loading", message: "", openUrl: "" });
    await lookupReplay({ opened: true });
  };

  const label = {
    idle: "Replay",
    loading: "Looking up…",
    available: "Replay",
    opened: "Opened ✓",
    notfound: "No replay",
    error: "Replay error",
  }[state.status];

  const colorClass = {
    idle: "text-cyan-400/90 hover:text-accent",
    loading: "text-muted",
    available: "text-cyan-400/90 hover:text-accent",
    opened: "text-success",
    notfound: "text-amber-400/90",
    error: "text-red-400/90",
  }[state.status];

  const iconSize = compact ? 10 : 11;
  const textSize = compact ? "text-[12px]" : "text-[13px]";

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={state.status === "loading"}
      title={state.message || __dlnsSiteText("frontend_components.ReplayButton_Download_this_match_s_replay")}
      className={`${textSize} font-heading font-semibold tracking-[.02em] flex items-center gap-1.5 transition-colors ${colorClass} disabled:cursor-wait`}
    >
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
      {label}
    </button>
  );
}
