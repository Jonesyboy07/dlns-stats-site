import React from "react";
import { ACCENTS, metricRows, tickerText } from "./overlayModel";

function Form({ results }) {
  if (!results?.length) return <span className="obs-empty">No recorded results</span>;
  return <span className="obs-form" aria-label={`Recent games, oldest to newest: ${results.join(", ")}`}>
    {results.map((result, index) => <i key={index} className={result === "W" ? "win" : "loss"}>{result}</i>)}
  </span>;
}

function Stat({ label, value, form = false }) {
  return <div className="obs-stat"><span>{label}</span><strong>{form ? <Form results={value} /> : value != null && value !== "" ? value : <span className="obs-empty">No recorded data</span>}</strong></div>;
}

function Team({ name, data, loading, error, fields, fallback }) {
  return <section className="obs-team">
    <div className="obs-team-title"><span className="obs-team-mark" aria-hidden="true">{(name || fallback).slice(0, 1).toUpperCase()}</span><h2>{name || fallback}</h2></div>
    {error ? <p className="obs-error" role="status">{error}</p> : loading ? <p className="obs-empty" role="status">Loading stats…</p> : (
      <div className="obs-stats">
        {fields.includes("record") && <Stat label="Recorded games · W–L" value={data?.record} />}
        {fields.includes("form") && <Stat label="Last 5 decided games" value={data?.form} form />}
      </div>
    )}
  </section>;
}

function MetricGrid({ data, metrics }) {
  return <div className="obs-stats obs-metrics">{metricRows(data, metrics).map((row) => <Stat key={row.key} label={row.label} value={row.value} />)}</div>;
}

export default function OverlayGraphic({ config, data = {}, loading = {}, errors = {}, preview = false }) {
  const { mode, theme, layout, accent, credit, label, fields } = config;
  const style = {
    "--obs-accent": config.accentColor || ACCENTS[accent], "--obs-radius": `${config.radius ?? 13}px`,
    "--obs-font-scale": (config.fontScale ?? 100) / 100, "--obs-opacity": (config.backgroundOpacity ?? 100) / 100,
  };
  if (mode === "text") return <div className={`obs-text obs-${theme} ${preview ? "obs-preview" : ""}`} style={{ ...style, color: config.textColor || "#fff", fontSize: `${config.textSize || 42}px`, textAlign: config.align || "left", borderRadius: `${config.radius ?? 13}px`, background: `color-mix(in srgb, ${theme === "light" ? "#f2f2f8" : "#151722"} ${(config.backgroundOpacity ?? 0)}%, transparent)`, textShadow: config.shadow === false ? "none" : "0 2px 8px #0008" }}>{config.text || "Your text"}</div>;
  const title = label || ({ matchup: "TEAM MATCHUP", player: "PLAYER SPOTLIGHT", score: "SERIES SCORE", match: "MATCH STATS", playerStats: "PLAYER STATS", live: "NIGHT SHIFT STREAM", ticker: "TICKER" }[mode] || "DLNS STATS");
  return <div className={`obs-graphic obs-${theme} obs-${layout} obs-mode-${mode} ${preview ? "obs-preview" : ""} ${config.shadow === false ? "obs-no-shadow" : ""}`} style={style}>
    {config.showHeader !== false && <div className="obs-top"><span><i />DLNS STATS</span><strong>{title}</strong>{credit && <span className="obs-credit">DLNS</span>}</div>}
    {mode === "matchup" && <div className="obs-matchup">
      <Team name={config.teamA} data={data.teamA} loading={loading.teamA} error={errors.teamA} fields={fields} fallback="Team A" />
      <span className="obs-vs">VS</span>
      <Team name={config.teamB} data={data.teamB} loading={loading.teamB} error={errors.teamB} fields={fields} fallback="Team B" />
    </div>}
    {mode === "player" && <section className="obs-player">
      <div className="obs-player-heading">
        {data.player?.avatar ? <img src={data.player.avatar} alt="" /> : <span className="obs-avatar" aria-hidden="true">{(config.player || "P").slice(0, 1).toUpperCase()}</span>}
        <div><span className="obs-eyebrow">DEADLOCK NIGHT SHIFT</span><h2>{config.player || "Select a player"}</h2></div>
      </div>
      {errors.player ? <p className="obs-error" role="status">{errors.player}</p> : loading.player ? <p className="obs-empty" role="status">Loading stats…</p> : <div className="obs-stats">
        {fields.includes("record") && <Stat label="Recorded games · W–L" value={data.player?.record} />}
        {fields.includes("form") && <Stat label="Last 5 decided games" value={data.player?.form} form />}
        {fields.includes("hero") && <Stat label="Most-played hero" value={data.player?.hero} />}
      </div>}
    </section>}
    {mode === "score" && <div className="obs-score">
      <h2>{config.teamA || "Team A"}</h2>
      <div><strong>{config.scoreA}</strong><span>:</span><strong>{config.scoreB}</strong></div>
      <h2>{config.teamB || "Team B"}</h2>
      {config.showFooter !== false && <p>Manually controlled score</p>}
    </div>}
    {mode === "match" && <section className="obs-data"><h2>{data.match?.teams || (config.matchId ? `Match ${config.matchId}` : "Latest recorded match")}</h2>{errors.match ? <p className="obs-error">{errors.match}</p> : loading.match ? <p className="obs-empty">Loading match stats…</p> : <MetricGrid data={data.match} metrics={config.metrics} />}</section>}
    {mode === "playerStats" && <section className="obs-data"><h2>{config.player || "Select a player"}</h2>{errors.performance ? <p className="obs-error">{errors.performance}</p> : loading.performance ? <p className="obs-empty">Loading player stats…</p> : <><MetricGrid data={data.performance} metrics={config.metrics} /><p className="obs-empty">Recorded games · averages per game unless noted</p></>}</section>}
    {mode === "live" && <section className="obs-live"><span className={`obs-live-dot obs-live-${data.live?.state || "unavailable"}`} /><div><h2>{data.live?.label || (loading.live ? "CHECKING…" : "STATUS UNAVAILABLE")}</h2>{data.live?.state === "live" && config.showTitle && data.live.title && <p>{data.live.title}</p>}{data.live?.state === "live" && config.showViewers && data.live.viewers != null && <small>{data.live.viewers.toLocaleString()} viewers</small>}{errors.live && <p className="obs-error">{errors.live}</p>}</div></section>}
    {mode === "ticker" && <section className="obs-ticker"><div className="obs-ticker-track" style={{ fontSize: `${config.textSize || 28}px`, color: config.textColor || "#fff" }}><span>{tickerText(config, config.tickerSource === "match" ? data.match : config.tickerSource === "player" ? data.performance : null)}</span><span aria-hidden="true">{tickerText(config, config.tickerSource === "match" ? data.match : config.tickerSource === "player" ? data.performance : null)}</span></div></section>}
  </div>;
}
