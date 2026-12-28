import React, { useCallback, useEffect, useRef, useState } from "react";
import SceneCanvas from "../components/overlays/SceneCanvas";
import { Picker, Range, Switch } from "../components/overlays/OverlayControls";
import { ACCENTS, DEFAULT_CONFIG, ELEMENT_MODES, MATCH_METRICS, MAX_ELEMENTS, METRIC_LABELS, PLAYER_METRICS, SCENE_HEIGHT, SCENE_WIDTH, asScene, defaultScene, jsonRequest, moveElement, newElementId, normalizeConfig, normalizeElement, overlayUrl, reorderElement, reorderTo, sceneConfig } from "../components/overlays/overlayModel";
import { readScoreDraft, readStudioMode, scoreHeaders, scoreSession, writeScoreDraft, writeStudioMode } from "../components/overlays/scoreSession";
import { usePageMeta } from "../utils/seo";

const demo = () => sceneConfig([
  normalizeElement({ id: "demo-score", type: "score", x: 64, y: 64 }),
  normalizeElement({ id: "demo-text", type: "text", x: 64, y: 260, width: 700, config: { mode: "text", text: "NIGHT SHIFT • LIVE", textSize: 48, backgroundOpacity: 0 } }),
  normalizeElement({ id: "demo-player", type: "player", x: 780, y: 64, width: 600, config: { mode: "player", player: "Player spotlight" } }),
  normalizeElement({ id: "demo-live", type: "live", x: 780, y: 300, width: 430 }),
  normalizeElement({ id: "demo-ticker", type: "ticker", x: 64, y: 470, width: 1150, config: { mode: "ticker", text: "NIGHT SHIFT • MATCH STATS • PLAYER STATS • LIVE" } }),
]);

function initialScene() {
  const draft = readStudioMode() === "score" ? readScoreDraft() : null;
  return draft?.config ? asScene(draft.config) : defaultScene();
}

function Inspector({ element, onChange, onConfig }) {
  if (!element) return <p className="scene-muted">Select an element to edit its settings.</p>;
  const config = element.config;
  const patch = (key, value) => onConfig({ [key]: value });
  const animation = element.animation || {};
  const animate = (key, value) => onChange({ animation: { ...animation, [key]: value } });
  const tickerMetrics = config.tickerSource === "match" ? MATCH_METRICS : PLAYER_METRICS;
  const metrics = element.type === "match" ? MATCH_METRICS : element.type === "playerStats" ? PLAYER_METRICS : tickerMetrics;
  return <>
    <div className="scene-inspector-title"><span>{ELEMENT_MODES.find((item) => item.id === element.type)?.title}</span><small>{element.locked ? "Position locked" : "Selected element"}</small></div>
    {element.type === "text" || (element.type === "ticker" && config.tickerSource === "text") ? <><label className="overlay-label">Text<textarea rows={3} maxLength={200} value={config.text} onChange={(event) => patch("text", event.target.value)} placeholder="Your text" /></label><Range label="Text size" value={config.textSize} min={12} max={120} onChange={(value) => patch("textSize", value)} suffix="px" /><label className="overlay-label">Text colour<input type="color" value={config.textColor} onChange={(event) => patch("textColor", event.target.value)} /></label><label className="overlay-label">Alignment<select value={config.align} onChange={(event) => patch("align", event.target.value)}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label></> : <>
      {["player", "playerStats"].includes(element.type) || (element.type === "ticker" && config.tickerSource === "player") ? <Picker label="Player" value={config.player} type="player" onChange={(value, id) => onConfig({ player: value, playerId: id })} /> : ["matchup", "score"].includes(element.type) ? <div className="overlay-pair"><Picker label="Team A" value={config.teamA} type="team" onChange={(value) => patch("teamA", value)} /><Picker label="Team B" value={config.teamB} type="team" onChange={(value) => patch("teamB", value)} /></div> : null}
      {(element.type === "match" || (element.type === "ticker" && config.tickerSource === "match")) && <><label className="overlay-label">Match ID<input inputMode="numeric" value={config.matchId} placeholder="Leave blank for latest" onChange={(event) => onConfig({ matchId: event.target.value.replace(/\D/g, "").slice(0, 24), latestMatch: !event.target.value })} /></label><Switch checked={config.latestMatch} onChange={(value) => onConfig({ latestMatch: value, ...(value ? { matchId: "" } : {}) })}>Use latest recorded match</Switch></>}
      {element.type === "score" && <div className="overlay-score-controls"><label>Team A score<input type="number" min="0" max="99" value={config.scoreA} onChange={(event) => patch("scoreA", Math.min(99, Math.max(0, Number(event.target.value))))} /></label><button type="button" onClick={() => onConfig({ scoreA: 0, scoreB: 0 })}>Reset</button><label>Team B score<input type="number" min="0" max="99" value={config.scoreB} onChange={(event) => patch("scoreB", Math.min(99, Math.max(0, Number(event.target.value))))} /></label></div>}
      <label className="overlay-label">Graphic title<input value={config.label} maxLength={60} placeholder={ELEMENT_MODES.find((item) => item.id === element.type)?.title} onChange={(event) => patch("label", event.target.value)} /></label>
      {["matchup", "player"].includes(element.type) && <fieldset className="overlay-fields"><legend>Stats to show</legend>{["record", "form", ...(element.type === "player" ? ["hero"] : [])].map((field) => <Switch key={field} checked={config.fields.includes(field)} onChange={(checked) => patch("fields", checked ? [...config.fields, field] : config.fields.filter((key) => key !== field))}>{field === "record" ? "Game record" : field === "form" ? "Recent form" : "Most-played hero"}</Switch>)}</fieldset>}
    </>}
    {element.type === "ticker" && <label className="overlay-label">Ticker source<select value={config.tickerSource} onChange={(event) => onConfig({ tickerSource: event.target.value, metrics: event.target.value === "match" ? ["duration", "kills", "souls"] : event.target.value === "player" ? ["games", "kda", "souls"] : [] })}><option value="text">Custom text</option><option value="match">Match stats</option><option value="player">Player stats</option></select></label>}
    {element.type === "live" && <><p className="scene-muted">Uses the Night Shift Twitch channel. Unavailable status is never shown as offline.</p><Switch checked={config.showTitle} onChange={(value) => patch("showTitle", value)}>Stream title</Switch><Switch checked={config.showViewers} onChange={(value) => patch("showViewers", value)}>Viewer count</Switch></>}
    {(element.type === "match" || element.type === "playerStats" || (element.type === "ticker" && config.tickerSource !== "text")) && <fieldset className="overlay-fields"><legend>Stats to show</legend>{metrics.map((key) => <Switch key={key} checked={config.metrics.includes(key)} onChange={(checked) => patch("metrics", checked ? [...config.metrics, key] : config.metrics.filter((item) => item !== key))}>{METRIC_LABELS[key]}</Switch>)}</fieldset>}
    <div className="scene-divider" />
    <div className="scene-position"><label>X<input type="number" min="0" max={SCENE_WIDTH} disabled={element.locked} value={element.x} onChange={(event) => onChange({ x: Number(event.target.value) })} /></label><label>Y<input type="number" min="0" max={SCENE_HEIGHT} disabled={element.locked} value={element.y} onChange={(event) => onChange({ y: Number(event.target.value) })} /></label></div>
    <Range label="Width" value={element.width} min={180} max={1400} step={10} onChange={(value) => onChange({ width: value })} suffix="px" />
    <Range label="Scale" value={element.scale} min={25} max={200} step={5} onChange={(value) => onChange({ scale: value })} suffix="%" />
    <Range label="Opacity" value={element.opacity} min={0} max={100} onChange={(value) => onChange({ opacity: value })} suffix="%" />
    <div className="scene-divider" />
    <div className="overlay-style"><fieldset><legend>Theme</legend><div>{["dark", "light"].map((value) => <button type="button" key={value} aria-pressed={config.theme === value} className={config.theme === value ? "active" : ""} onClick={() => patch("theme", value)}>{value}</button>)}</div></fieldset>{element.type !== "text" && <fieldset><legend>Layout</legend><div>{["wide", "compact"].map((value) => <button type="button" key={value} aria-pressed={config.layout === value} className={config.layout === value ? "active" : ""} onClick={() => patch("layout", value)}>{value}</button>)}</div></fieldset>}</div>
    <fieldset className="overlay-colors"><legend>Accent</legend><div>{Object.entries(ACCENTS).map(([key, value]) => <button type="button" key={key} title={key} aria-label={key} aria-pressed={config.accent === key && !config.accentColor} className={config.accent === key && !config.accentColor ? "active" : ""} style={{ "--swatch": value }} onClick={() => onConfig({ accent: key, accentColor: "" })} />)}<input type="color" aria-label="Custom accent" value={config.accentColor || ACCENTS[config.accent]} onChange={(event) => patch("accentColor", event.target.value)} /></div></fieldset>
    <Range label="Background opacity" value={config.backgroundOpacity} min={0} max={100} onChange={(value) => patch("backgroundOpacity", value)} suffix="%" />
    <Range label="Corner radius" value={config.radius} min={0} max={40} onChange={(value) => patch("radius", value)} suffix="px" />
    {element.type !== "text" && <Range label="Font scale" value={config.fontScale} min={60} max={160} step={5} onChange={(value) => patch("fontScale", value)} suffix="%" />}
    <Switch checked={config.shadow} onChange={(value) => patch("shadow", value)}>Shadow</Switch>
    {element.type !== "text" && <><Switch checked={config.showHeader} onChange={(value) => patch("showHeader", value)}>Graphic header</Switch><Switch checked={config.credit} onChange={(value) => patch("credit", value)}>DLNS credit</Switch>{element.type === "score" && <Switch checked={config.showFooter} onChange={(value) => patch("showFooter", value)}>Manual score label</Switch>}</>}
    <details className="scene-motion-controls"><summary>Motion & animation</summary><div className="scene-motion-presets">{[["none", "None"], ["fade", "Fade in/out"], ["slide", "Slide in/out"], ["pulse", "Pulse"], ...(["text", "ticker"].includes(element.type) ? [["scroll", "Scroll"]] : [])].map(([key, title]) => <button type="button" key={key} onClick={() => onChange({ animation: { ...animation, enter: key === "fade" || key === "slide" ? key : "none", exit: key === "fade" || key === "slide" ? key : "none", motion: key === "scroll" || key === "pulse" ? key : key !== "none" && element.type === "ticker" ? "scroll" : "none" } })}>{title}</button>)}</div><label className="overlay-label">Enter<select value={animation.enter} onChange={(event) => animate("enter", event.target.value)}><option value="none">None</option><option value="fade">Fade</option><option value="slide">Slide</option></select></label><label className="overlay-label">Exit<select value={animation.exit} onChange={(event) => animate("exit", event.target.value)}><option value="none">None</option><option value="fade">Fade</option><option value="slide">Slide</option></select></label><Range label="Duration" value={animation.duration} min={0.2} max={8} step={0.1} onChange={(value) => animate("duration", value)} suffix="s" /><Range label="Delay" value={animation.delay} min={0} max={10} step={0.1} onChange={(value) => animate("delay", value)} suffix="s" /><Range label="Scroll speed" value={animation.speed} min={4} max={60} onChange={(value) => animate("speed", value)} suffix="s" /></details>
  </>;
}

function Editor({ user }) {
  const [scene, setScene] = useState(initialScene);
  const [name, setName] = useState("My scene");
  const [active, setActive] = useState(null);
  const [presets, setPresets] = useState([]);
  const [selected, setSelected] = useState(null);
  const [grid, setGrid] = useState(true);
  const [safe, setSafe] = useState(false);
  const [snap, setSnap] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [previewId, setPreviewId] = useState(null);
  const [dragging, setDragging] = useState(false);
  const previewTimer = useRef(null);
  const [legacyScore, setLegacyScore] = useState(() => readStudioMode() === "score" ? readScoreDraft()?.token : null);
  const [, setHistoryVersion] = useState(0);
  const history = useRef({ past: [], future: [] });
  const sceneRef = useRef(scene);
  const dragBase = useRef(null);
  const saved = useRef("");
  const inFlight = useRef(false);
  const failedAuto = useRef("");
  sceneRef.current = scene;
  const fingerprint = (value, title) => JSON.stringify([value, title]);
  const dirty = Boolean(active && saved.current !== fingerprint(scene, name));

  const load = useCallback(async () => {
    const result = await jsonRequest("/api/overlays");
    setPresets(result.presets || []);
  }, []);
  useEffect(() => { load().catch((err) => setError(err.message)); }, [load]);
  useEffect(() => { if (!scene.elements.some((item) => item.id === selected)) setSelected(scene.elements.at(-1)?.id || null); }, [scene.elements, selected]);
  useEffect(() => { setCopied(false); }, [scene]);
  useEffect(() => () => clearTimeout(previewTimer.current), []);

  const push = (old) => {
    history.current.past = [...history.current.past.slice(-29), old];
    history.current.future = [];
    setHistoryVersion((value) => value + 1);
  };
  const change = (next, record = true) => {
    const old = sceneRef.current;
    const value = typeof next === "function" ? next(old) : next;
    if (JSON.stringify(value) === JSON.stringify(old)) return;
    if (record) push(old);
    sceneRef.current = value;
    setScene(value);
  };
  const undo = () => {
    const previous = history.current.past.pop();
    if (!previous) return;
    history.current.future.push(sceneRef.current);
    sceneRef.current = previous; setScene(previous); setHistoryVersion((value) => value + 1);
  };
  const redo = () => {
    const next = history.current.future.pop();
    if (!next) return;
    history.current.past.push(sceneRef.current);
    sceneRef.current = next; setScene(next); setHistoryVersion((value) => value + 1);
  };
  const patchElement = (id, patch) => change((old) => ({ ...old, elements: old.elements.map((item) => item.id === id ? normalizeElement({ ...item, ...patch }) : item) }));
  const patchConfig = (id, patch) => change((old) => ({ ...old, elements: old.elements.map((item) => item.id === id ? normalizeElement({ ...item, config: { ...item.config, ...patch } }) : item) }));
  const add = (type, position) => {
    if (scene.elements.length >= MAX_ELEMENTS) return;
    const index = scene.elements.length;
    const element = normalizeElement({ id: newElementId(), type, x: position?.x ?? 64 + (index % 2) * 760, y: position?.y ?? 64 + Math.floor(index / 2) * 150, config: type === "text" || type === "ticker" ? { mode: type, text: type === "ticker" ? "NIGHT SHIFT • YOUR TICKER TEXT" : "Your text", backgroundOpacity: 0 } : { mode: type } });
    change((old) => ({ ...old, elements: [...old.elements, element] })); setSelected(element.id);
  };
  const preview = () => {
    if (!selected) return;
    setPreviewId(null); clearTimeout(previewTimer.current);
    requestAnimationFrame(() => setPreviewId(selected));
    previewTimer.current = setTimeout(() => setPreviewId(null), 2200);
  };
  const dropElement = (event) => {
    event.preventDefault(); setDragging(false);
    const type = event.dataTransfer.getData("application/x-dlns-element");
    if (!ELEMENT_MODES.some((item) => item.id === type)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    add(type, { x: Math.max(0, Math.min(SCENE_WIDTH - 180, Math.round((event.clientX - rect.left) / rect.width * SCENE_WIDTH / 10) * 10)), y: Math.max(0, Math.min(SCENE_HEIGHT - 80, Math.round((event.clientY - rect.top) / rect.height * SCENE_HEIGHT / 10) * 10)) });
  };
  const dropLayer = (event, target) => {
    event.preventDefault();
    const id = event.dataTransfer.getData("application/x-dlns-layer");
    if (!id) return;
    const index = scene.elements.findIndex((item) => item.id === target);
    change((old) => reorderTo(old, id, index));
  };
  const duplicate = () => {
    const item = scene.elements.find((element) => element.id === selected);
    if (!item || scene.elements.length >= MAX_ELEMENTS) return;
    const copy = { ...item, id: newElementId(), x: Math.min(SCENE_WIDTH, item.x + 32), y: Math.min(SCENE_HEIGHT, item.y + 32) };
    change((old) => ({ ...old, elements: [...old.elements, copy] })); setSelected(copy.id);
  };
  const remove = () => {
    if (!selected) return;
    change((old) => ({ ...old, elements: old.elements.filter((item) => item.id !== selected) }));
  };
  const save = useCallback(async (copy = false, automatic = false) => {
    if (inFlight.current) return null;
    const value = normalizeConfig(sceneRef.current);
    const title = name.trim();
    if (!title) { setError("Give this scene a name before saving."); return null; }
    if (!automatic) failedAuto.current = "";
    const target = copy ? null : active;
    inFlight.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const claim = !target && !copy && legacyScore ? legacyScore : null;
      const result = await jsonRequest(target ? `/api/overlays/${encodeURIComponent(target)}` : "/api/overlays", {
        method: target ? "PUT" : "POST", headers: claim ? scoreHeaders(scoreSession()) : { "Content-Type": "application/json" },
        body: JSON.stringify({ name: title, config: value, ...(claim ? { score_id: claim } : {}) }),
      });
      setActive(result.preset.id); saved.current = fingerprint(value, title); setLegacyScore(null);
      failedAuto.current = "";
      if (claim) { writeScoreDraft(null); writeStudioMode("scene"); }
      setNotice("Scene saved."); await load();
      return result.preset.id;
    } catch (err) { if (automatic) failedAuto.current = fingerprint(value, title); setError(err.message); return null; }
    finally { inFlight.current = false; setBusy(false); }
  }, [active, name, load, legacyScore]);
  useEffect(() => {
    if (!active || !dirty || busy || failedAuto.current === fingerprint(scene, name)) return undefined;
    const timer = setTimeout(() => save(false, true), 550);
    return () => clearTimeout(timer);
  }, [active, dirty, busy, scene, name, save]);

  const open = (preset) => {
    const value = asScene(preset.config);
    sceneRef.current = value; setScene(value); setName(preset.name); setActive(preset.id); setLegacyScore(null);
    saved.current = fingerprint(value, preset.name); setSelected(value.elements[0]?.id || null);
    writeStudioMode("scene");
    history.current = { past: [], future: [] }; setHistoryVersion((value) => value + 1); setError(""); setNotice("");
  };
  const fresh = () => {
    const value = defaultScene();
    sceneRef.current = value; setScene(value); setActive(null); setName("My scene"); setSelected(value.elements[0]?.id); setLegacyScore(null);
    writeScoreDraft(null); writeStudioMode("scene");
    history.current = { past: [], future: [] }; setHistoryVersion((value) => value + 1); setError(""); setNotice("");
  };
  const removePreset = async (id) => {
    if (!window.confirm("Delete this scene? Its OBS URL will stop working.")) return;
    try { await jsonRequest(`/api/overlays/${encodeURIComponent(id)}`, { method: "DELETE" }); if (active === id) fresh(); await load(); }
    catch (err) { setError(err.message); }
  };
  const copy = async () => {
    const id = active || await save();
    if (!id) return;
    const url = overlayUrl(scene, id);
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      else { const field = document.getElementById("scene-url"); field.select(); if (!document.execCommand("copy")) throw new Error(); }
      setCopied(true);
    } catch { setError("Could not copy automatically. Select the OBS URL below."); }
  };
  const selectedElement = scene.elements.find((item) => item.id === selected);
  const url = active ? overlayUrl(scene, active) : "";
  return <div className="scene-editor">
    <div className="scene-toolbar"><div><span>YOUR SCENE</span><input aria-label="Scene name" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} /></div><div className="scene-toolbar-actions"><button type="button" title="Undo" aria-label="Undo" disabled={!history.current.past.length} onClick={undo}>↶</button><button type="button" title="Redo" aria-label="Redo" disabled={!history.current.future.length} onClick={redo}>↷</button><span className="scene-save-state">{busy ? "Saving…" : active && dirty ? "Unsaved changes" : active ? "Saved" : "Not saved"}</span><button type="button" className="scene-primary" onClick={() => save()} disabled={busy || !name.trim()}>{busy ? "Saving…" : active ? "Save changes" : "Save scene"}</button>{active && <button type="button" onClick={() => save(true)} disabled={busy}>Save a copy</button>}</div></div>
    <div className="scene-layout">
      <aside className="scene-panel scene-layers"><div className="scene-panel-title"><h2>Elements</h2><small>{scene.elements.length}/{MAX_ELEMENTS}</small></div><div className="scene-add">{ELEMENT_MODES.map((mode) => <button type="button" key={mode.id} draggable disabled={scene.elements.length >= MAX_ELEMENTS} onDragStart={(event) => { event.dataTransfer.setData("application/x-dlns-element", mode.id); setDragging(true); }} onDragEnd={() => setDragging(false)} onClick={() => add(mode.id)} title={mode.description}><b>{mode.icon}</b>{mode.title}</button>)}</div><div className="scene-layer-list">{[...scene.elements].reverse().map((element) => <div key={element.id} draggable onDragStart={(event) => event.dataTransfer.setData("application/x-dlns-layer", element.id)} onDragOver={(event) => event.preventDefault()} onDrop={(event) => dropLayer(event, element.id)} className={selected === element.id ? "selected" : ""}><button type="button" onClick={() => setSelected(element.id)}><span>{ELEMENT_MODES.find((item) => item.id === element.type)?.icon}</span><strong>{element.type === "text" ? element.config.text || "Text" : element.config.label || ELEMENT_MODES.find((item) => item.id === element.type)?.title}</strong></button><button type="button" title={element.visible ? "Hide" : "Show"} aria-label={element.visible ? "Hide element" : "Show element"} onClick={() => patchElement(element.id, { visible: !element.visible })}>{element.visible ? "◉" : "○"}</button><button type="button" title={element.locked ? "Unlock position" : "Lock position"} aria-label={element.locked ? "Unlock position" : "Lock position"} onClick={() => patchElement(element.id, { locked: !element.locked })}>{element.locked ? "▣" : "▢"}</button></div>)}</div><div className="scene-layer-actions"><button type="button" aria-label="Move layer up" disabled={!selected} onClick={() => change((old) => reorderElement(old, selected, 1))}>↑</button><button type="button" aria-label="Move layer down" disabled={!selected} onClick={() => change((old) => reorderElement(old, selected, -1))}>↓</button><button type="button" disabled={!selected || scene.elements.length >= MAX_ELEMENTS} onClick={duplicate}>Duplicate</button><button type="button" disabled={!selected} onClick={remove}>Delete</button></div><small className="scene-muted">Click or drag an element onto the canvas. Drag layers to reorder; arrow keys move 1px, Shift moves 10px.</small></aside>
      <section className="scene-center"><div className="scene-canvas-tools"><span>1920 × 1080 · 16:9</span><div><button type="button" aria-pressed={grid} onClick={() => setGrid(!grid)}>Grid</button><button type="button" aria-pressed={safe} onClick={() => setSafe(!safe)}>Safe area</button><button type="button" aria-pressed={snap} onClick={() => setSnap(!snap)}>Snap</button><button type="button" disabled={!selected} onClick={preview}>Preview motion</button></div></div><div className={`scene-editor-stage ${dragging ? "scene-drop-active" : ""}`} onDragOver={(event) => event.preventDefault()} onDrop={dropElement}><SceneCanvas scene={scene} editor selected={selected} grid={grid} safe={safe} previewId={previewId} onSelect={setSelected} onDragStart={() => { dragBase.current = sceneRef.current; }} onDragEnd={() => { if (dragBase.current && JSON.stringify(dragBase.current) !== JSON.stringify(sceneRef.current)) push(dragBase.current); dragBase.current = null; }} onMove={(id, x, y) => change((old) => moveElement(old, id, x, y, snap ? 10 : 1), false)} onResize={(id, width) => change((old) => ({ ...old, elements: old.elements.map((item) => item.id === id ? { ...item, width: Math.round(Math.max(180, Math.min(1400, width)) / 10) * 10 } : item) }), false)} /></div><div className="scene-preview-note">Checkerboard, grid and guides are editor-only. The OBS source is transparent unless you add a scene background.</div><div className="scene-export"><div><strong>One scene. One OBS URL.</strong><small>Save, then add a Browser Source at 1920 × 1080.</small></div><div className="overlay-url"><input id="scene-url" aria-label="OBS scene URL" readOnly value={url} placeholder="Save to generate your short URL" onFocus={(event) => event.target.select()} /><button type="button" onClick={copy}>{copied ? "Copied!" : "Copy URL"}</button></div>{url && <a href={url} target="_blank" rel="noreferrer">Open graphic ↗</a>}</div>{notice && <p className="overlay-notice" role="status">{notice}</p>}{error && <p className="overlay-error" role="alert">{error}</p>}</section>
      <aside className="scene-panel"><div className="scene-panel-title"><h2>Inspector</h2><small>{selectedElement ? "Element" : "Scene"}</small></div><Inspector element={selectedElement} onChange={(patch) => patchElement(selected, patch)} onConfig={(patch) => patchConfig(selected, patch)} /><div className="scene-divider" /><h3 className="scene-subtitle">Scene background</h3><label className="overlay-label">Colour<input type="color" value={scene.background} onChange={(event) => change((old) => ({ ...old, background: event.target.value }))} /></label><Range label="Opacity" value={scene.backgroundOpacity} min={0} max={100} onChange={(value) => change((old) => ({ ...old, backgroundOpacity: value }))} suffix="%" /></aside>
    </div>
    <section className="scene-library"><div><h2>Your scenes</h2><button type="button" onClick={fresh}>+ New scene</button></div>{!presets.length ? <p>No saved scenes yet.</p> : <div>{presets.map((preset) => <article key={preset.id}><button type="button" onClick={() => open(preset)}><strong>{preset.name}</strong><small>{preset.config.mode === "scene" ? `${preset.config.elements.length} elements` : ELEMENT_MODES.find((item) => item.id === preset.config.mode)?.title}</small></button><button type="button" aria-label={`Delete ${preset.name}`} onClick={() => removePreset(preset.id)}>×</button></article>)}</div>}</section>
  </div>;
}

export default function OverlaySceneStudio() {
  usePageMeta({ title: "OBS Overlay Studio — DLNS Stats", description: "Build a multi-element OBS scene with DLNS stats.", canonicalPath: "/overlays" });
  const [user, setUser] = useState(undefined);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    jsonRequest("/auth/api/me").then((result) => { if (alive) setUser(result.user || null); }).catch((err) => { if (alive) { setError(err.message); setUser(null); } });
    return () => { alive = false; };
  }, []);
  return <div className="overlay-studio scene-studio"><header className="overlay-hero"><div><span className="overlay-kicker"><i /> BUILT FOR YOUR STREAM</span><h1>OBS Overlay Studio<span>.</span></h1><p>Build a scene, not just a graphic. Combine scores, players, teams and text in one transparent OBS source.</p></div><div className="overlay-account">{user ? <><strong>{user.username}</strong><span>Signed in with Discord</span></> : <><a href="/auth/login?next=/overlays">Sign in with Discord</a><span>Required to edit and save scenes.</span></>}</div></header>
    {user ? <Editor user={user} /> : <section className="scene-public"><div><h2>{user === undefined ? "Loading the studio…" : "Your stream. Your scene."}</h2><p>{user === undefined ? "Checking your Discord session." : "Preview the scene below. Sign in with Discord to add elements, customise them and save your own OBS URL."}</p>{user === null && <a href="/auth/login?next=/overlays">Sign in to edit ↗</a>}{error && <p role="alert">{error}</p>}</div><div className="scene-editor-stage"><SceneCanvas scene={demo()} demo /></div><small>Example preview only · Existing overlay links still work without signing in.</small></section>}
  </div>;
}
