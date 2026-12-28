import React, { useEffect, useRef, useState } from "react";
import { jsonRequest } from "./overlayModel";

export function Picker({ label, value, type, onChange }) {
  const [query, setQuery] = useState(value || "");
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const root = useRef(null);
  useEffect(() => { setQuery(value || ""); }, [value]);
  useEffect(() => {
    const outside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  useEffect(() => {
    if (!open || query.trim().length < 2) { setOptions([]); setLoading(false); setError(""); return undefined; }
    let alive = true;
    setLoading(true); setError("");
    const timer = setTimeout(async () => {
      try {
        const result = await jsonRequest(`/db/search/suggest?q=${encodeURIComponent(query.trim())}`);
        if (alive) setOptions((result.results || []).filter((item) => item.type === (type === "team" ? "team" : "user")));
      } catch (err) { if (alive) { setOptions([]); setError(err.message); } }
      finally { if (alive) setLoading(false); }
    }, 220);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, open, type]);
  const select = (item) => { onChange(item.text, type === "player" ? item.url.split("/").pop() : ""); setQuery(item.text); setOpen(false); };
  return <div className="overlay-picker" ref={root}>
    <label>{label}<input value={query} maxLength={80} placeholder={type === "team" ? "Search teams or enter a name" : "Search players"} onFocus={() => setOpen(true)} onChange={(event) => { setQuery(event.target.value); setOpen(true); onChange(event.target.value, ""); }} onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); if (event.key === "Enter" && options.length) { event.preventDefault(); select(options[0]); } }} aria-expanded={open} autoComplete="off" /></label>
    {open && query.trim().length >= 2 && <div className="overlay-options">
      {loading && <span>Searching…</span>}
      {!loading && error && <span role="alert">{error}</span>}
      {!loading && !error && !options.length && <span>No {type === "team" ? "teams" : "players"} found.</span>}
      {!loading && !error && options.map((item) => <button type="button" key={item.url} onClick={() => select(item)}>{item.text}<small>{type === "team" ? `${item.meta || 0} games` : `#${item.url.split("/").pop()}`}</small></button>)}
    </div>}
  </div>;
}

export function Switch({ checked, onChange, children }) {
  return <label className="overlay-switch"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span />{children}</label>;
}

export function Range({ label, value, min, max, step = 1, onChange, suffix = "" }) {
  return <label className="scene-range">{label}<span><input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} /><output>{value}{suffix}</output></span></label>;
}
