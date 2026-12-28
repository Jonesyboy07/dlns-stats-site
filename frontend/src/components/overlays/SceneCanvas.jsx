import React, { memo, useEffect, useRef, useState } from "react";
import OverlayGraphic from "./OverlayGraphic";
import useOverlayData from "./useOverlayData";
import { SCENE_HEIGHT, SCENE_WIDTH } from "./overlayModel";

const DEMO = { record: "12–4", form: ["W", "W", "L", "W", "W"], hero: "Haze · 18 games" };

const SceneElement = memo(function SceneElement({ element, demo, preview, editor }) {
  const state = useOverlayData(demo ? {} : element.config);
  const config = demo && element.type === "score" ? { ...element.config, teamA: "Team A", teamB: "Team B", scoreA: 2, scoreB: 1 } : element.config;
  const data = demo ? { teamA: DEMO, teamB: DEMO, player: DEMO, performance: { name: "Player", games: 18, wins: 12, kda: "3.20", souls: "1,200" }, match: { teams: "Team A vs Team B", duration: "32:10", kills: "74", souls: "120,000" }, live: { state: "live", label: "LIVE", viewers: 125 } } : state.data;
  const animation = element.animation || {};
  const motion = animation.motion || "none";
  return <div className={`scene-motion ${motion === "scroll" ? "scene-scroll" : motion === "pulse" ? "scene-pulse" : ""} ${!editor && element.visible ? `scene-enter-${animation.enter || "none"}` : ""} ${!editor && !element.visible ? `scene-exit-${animation.exit || "none"}` : ""} ${preview ? `scene-preview scene-preview-${animation.enter || "none"} scene-preview-exit-${animation.exit || "none"}` : ""}`} style={{ "--motion-duration": `${animation.duration || 0.6}s`, "--motion-delay": `${animation.delay || 0}s`, "--motion-speed": `${animation.speed || 18}s` }}>
    <OverlayGraphic config={config} data={data} loading={demo ? {} : state.loading} errors={demo ? {} : state.errors} />
  </div>;
});

export default function SceneCanvas({ scene, editor = false, demo = false, selected, onSelect, onMove, onResize, onDragStart, onDragEnd, grid = false, safe = false, previewId }) {
  const container = useRef(null);
  const [scale, setScale] = useState(1);
  const drag = useRef(null);
  const frame = useRef(null);
  const seenVisible = useRef(new Set(scene.elements?.filter((element) => element.visible).map((element) => element.id)));
  useEffect(() => {
    scene.elements?.forEach((element) => { if (element.visible) seenVisible.current.add(element.id); });
  }, [scene.elements]);
  useEffect(() => {
    const node = container.current;
    if (!node) return undefined;
    const measure = () => setScale(Math.min(node.clientWidth / SCENE_WIDTH, node.clientHeight / SCENE_HEIGHT || 1));
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const start = (event, element, resize = false) => {
    if (!editor || element.locked || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    onSelect?.(element.id);
    onDragStart?.();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { id: element.id, x: element.x, y: element.y, width: element.width, startX: event.clientX, startY: event.clientY, resize };
  };
  const move = (event) => {
    const current = drag.current;
    if (!current) return;
    const dx = (event.clientX - current.startX) / scale;
    const dy = (event.clientY - current.startY) / scale;
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (current.resize) onResize?.(current.id, current.width + dx);
      else onMove?.(current.id, current.x + dx, current.y + dy);
    });
  };
  const stop = (event) => {
    const current = drag.current;
    if (!current) return;
    if (frame.current) cancelAnimationFrame(frame.current);
    const dx = (event.clientX - current.startX) / scale;
    const dy = (event.clientY - current.startY) / scale;
    if (current.resize) onResize?.(current.id, current.width + dx);
    else onMove?.(current.id, current.x + dx, current.y + dy);
    drag.current = null; onDragEnd?.();
  };
  const key = (event, element) => {
    if (!editor || element.locked || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    onMove?.(element.id, element.x + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0), element.y + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0));
  };
  const background = scene.background || "#000000";
  return <div ref={container} className={`scene-canvas ${editor ? "scene-editor-canvas" : ""}`} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop}>
    <div className="scene-surface" style={{ transform: `scale(${scale})`, background: `${background}${Math.round((scene.backgroundOpacity || 0) * 255 / 100).toString(16).padStart(2, "0")}` }}>
      {grid && editor && <div className="scene-grid" />}
      {safe && editor && <div className="scene-safe" />}
      {scene.elements?.map((element, index) => <div key={element.id} className={`scene-element ${editor ? "scene-editable" : ""} ${editor && selected === element.id ? "scene-selected" : ""} ${!element.visible ? "scene-hidden" : ""}`} style={{ left: element.x, top: element.y, width: element.width, transform: `scale(${(element.scale || 100) / 100})`, opacity: editor || element.visible || (element.animation?.exit && element.animation.exit !== "none") ? (element.opacity ?? 100) / 100 : 0, zIndex: index + 1, visibility: !editor && !element.visible ? "hidden" : undefined, transition: !editor && element.animation?.exit && element.animation.exit !== "none" ? `visibility 0s linear ${element.animation?.duration || 0.6}s` : undefined }} role={editor ? "button" : undefined} tabIndex={editor ? 0 : undefined} aria-label={editor ? `Select ${element.type} element` : undefined} onPointerDown={(event) => start(event, element)} onClick={() => editor && onSelect?.(element.id)} onKeyDown={(event) => key(event, element)}>
        {(element.visible || editor || seenVisible.current.has(element.id) && element.animation?.exit !== "none" && element.animation?.exit) && <SceneElement element={element} demo={demo} preview={editor && previewId === element.id} editor={editor} />}
        {editor && selected === element.id && !element.locked && <span className="scene-resize" aria-hidden="true" onPointerDown={(event) => start(event, element, true)} />}
      </div>)}
      {editor && !scene.elements?.length && <div className="scene-empty">Add an element to start your scene.</div>}
    </div>
  </div>;
}
