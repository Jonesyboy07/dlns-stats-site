import { useCallback, useEffect, useRef, useState } from "react";
import { jsonRequest, normalizeConfig } from "./overlayModel";
import { newScoreUuid, readScoreDraft, scoreHeaders, scoreSession, scoreStorageAvailable, writeScoreDraft } from "./scoreSession";

export default function useScoreOverlay(config, active) {
  const [draft, setDraft] = useState(readScoreDraft);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [storage, setStorage] = useState(true);
  const [generation, setGeneration] = useState(0);
  const queue = useRef(Promise.resolve());
  const creation = useRef(null);
  const current = useRef(draft);
  current.current = draft;
  const key = JSON.stringify(normalizeConfig(config));

  const remember = useCallback((value) => {
    current.current = value;
    writeScoreDraft(value);
    setDraft(value);
    setStorage(scoreStorageAvailable());
  }, []);

  const ensure = useCallback(async (value) => {
    const session = scoreSession();
    let saved = current.current;
    if (!saved) {
      saved = { uuid: newScoreUuid(), token: null, config: normalizeConfig(value) };
      remember(saved);
    }
    if (saved.token) return saved;
    if (creation.current?.uuid === saved.uuid) return creation.current.promise;
    const pending = jsonRequest("/api/overlays/score", {
      method: "POST", headers: scoreHeaders(session), body: JSON.stringify({ uuid: saved.uuid, config: normalizeConfig(value) }),
    }).then((result) => {
      const next = { ...saved, token: result.id, config: normalizeConfig(value), synced: JSON.stringify(normalizeConfig(result.config)) };
      if (current.current?.uuid === saved.uuid) remember(next);
      return next;
    }).finally(() => { if (creation.current?.uuid === saved.uuid) creation.current = null; });
    creation.current = { uuid: saved.uuid, promise: pending };
    return pending;
  }, [remember]);

  useEffect(() => {
    if (config.mode !== "score" || active) return undefined;
    let alive = true;
    const value = normalizeConfig(config);
    if (!current.current) {
      try { remember({ uuid: newScoreUuid(), token: null, config: value }); }
      catch (err) { setError(err.message); return undefined; }
    } else if (JSON.stringify(current.current.config) !== key) {
      remember({ ...current.current, config: value });
    }
    const timer = setTimeout(async () => {
      try {
        setStatus("Saving score…"); setError("");
        const saved = await ensure(value);
        if (saved.token && saved.synced !== key) {
          const token = saved.token;
          const update = queue.current.catch(() => {}).then(() => jsonRequest(`/api/overlays/score/${encodeURIComponent(token)}`, {
            method: "PUT", headers: scoreHeaders(scoreSession()), body: JSON.stringify({ config: value }),
          }));
          queue.current = update;
          await update;
          if (alive && current.current?.token === token) remember({ ...current.current, config: value, synced: key });
        }
        if (alive) { setStatus("Score is live"); setStorage(scoreStorageAvailable()); }
      } catch (err) {
        if (alive) { setStatus(""); setError(err.message); }
      }
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [active, config, key, ensure, remember, generation]);

  const reset = useCallback(() => {
    remember(null);
    setStatus(""); setError("");
    setGeneration((value) => value + 1);
  }, [remember]);

  return { draft, ensure, reset, status, error, storage };
}
