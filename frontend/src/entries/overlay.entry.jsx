import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import OverlayGraphic from "../components/overlays/OverlayGraphic";
import OverlayStatus from "../components/overlays/OverlayStatus";
import SceneCanvas from "../components/overlays/SceneCanvas";
import useOverlayData from "../components/overlays/useOverlayData";
import { decodeConfig, jsonRequest } from "../components/overlays/overlayModel";
import "../App.css";

function Display() {
  const [config, setConfig] = useState(null);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [nearExpiry, setNearExpiry] = useState(false);
  const [revision, setRevision] = useState(0);
  const token = window.location.pathname.match(/^\/(?:overlay|o)\/([^/]+)\/?$/)?.[1];
  useEffect(() => {
    if (!token) {
      try { setConfig(decodeConfig(window.location.search)); setError(""); }
      catch (err) { setError(err.message); }
      return undefined;
    }
    let alive = true;
    let mutable = true;
    let timer;
    const refresh = async () => {
      try {
        const result = await jsonRequest(`/api/overlays/${encodeURIComponent(token)}`);
        if (alive) {
          setConfig((old) => JSON.stringify(old) === JSON.stringify(result.config) ? old : result.config);
          setError("");
          setExpired(false);
          if (result.near_expiry) setNearExpiry(true);
          if (result.mutable === false && mutable) { mutable = false; clearInterval(timer); timer = setInterval(refresh, 60 * 60 * 1000); }
          if (result.poll_interval && result.poll_interval !== 10000 && mutable) { clearInterval(timer); timer = setInterval(refresh, result.poll_interval); }
        }
      } catch (err) {
        if (alive) {
          if (err.status === 410 || err.code === "overlay_expired") { setExpired(true); setConfig(null); clearInterval(timer); }
          setError(err.message);
        }
      }
    };
    refresh();
    timer = setInterval(refresh, 10000);
    const visible = () => { if (!document.hidden) { setRevision((value) => value + 1); refresh(); } };
    document.addEventListener("visibilitychange", visible);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [token]);
  useEffect(() => {
    if (!nearExpiry) return undefined;
    const timer = setTimeout(() => setNearExpiry(false), 15000);
    return () => clearTimeout(timer);
  }, [nearExpiry]);
  const data = useOverlayData(config || {});
  if (expired) return <div className="obs-overlay-root"><OverlayStatus expired /></div>;
  if (!config) return error ? <div className="obs-display-error" role="alert">{error}</div> : null;
  return <div className="obs-overlay-root" data-revision={revision}>{config.mode === "scene" ? <SceneCanvas scene={config} /> : <OverlayGraphic config={config} {...data} />}{nearExpiry && <OverlayStatus nearExpiry />}{error && <div className="obs-display-error" role="status">Overlay unavailable: {error}</div>}</div>;
}

ReactDOM.createRoot(document.getElementById("root")).render(<React.StrictMode><Display /></React.StrictMode>);
