import { siteText as __dlnsSiteText } from "../utils/siteText.js";
/**
 * The timeline's header: the section title, the scoreline at the current second, the
 * soul lead, the share button -- and the turning points that let a reader jump to the
 * moments the match turned.
 *
 * Kills, souls, alive counts, the lead and the tug bar all read the same second, so
 * scrubbing reads as a scoreboard filling in rather than as a summary of the result.
 * Everything is null-tolerant: a match without soul snapshots loses the souls line,
 * the lead and the tug bar, and the turning-point row explains why.
 *
 * Souls come from one of two places, and the header always says which (`soulsSource`):
 * the parsed replay, every second, or -- for a match whose demo has not been parsed --
 * the stats snapshots, minutes apart. Snapshot readings are the last snapshot at or
 * before the clock, labelled with its time, and turning points are left out because
 * they would have to be guessed between snapshots.
 *
 * Spoiler-safe is the site-wide spoiler setting, not a separate switch: with it on the
 * turning points stay hidden behind a "Show anyway" button, because a chip naming the
 * team that came back is the result.
 */

import { useEffect, useRef, useState } from "react";
import Button from "./Button";
import { clock, matchTimeParam } from "../utils/matchTimeline";
import { EVEN_LEAD_SOULS } from "../utils/matchTimelineModel";
import { formatCompact } from "../utils/format";
import { TEAM_STROKE, TEAM_TEXT } from "../utils/matchTimelineMap";

/** How long the button says "Copied" before going back to offering the link. */
const COPIED_MS = 1600;

/** A turning point stays lit while the playhead is inside it, plus this grace. */
const TURNING_POINT_ACTIVE_GRACE_S = 30;

const LABEL = "font-valve-oracle text-[11px] font-semibold uppercase tracking-[0.12em] text-muted";
const MONO = "tabular-nums";

/** One side of the score row: name, souls + alive, and the kill score. */
function TeamScore({ team, teamName, kills, souls, alive, align = "left" }) {
  const color = TEAM_TEXT[team];
  const soulsText = souls == null ? "— souls" : `${formatCompact(souls)} souls`;
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${align === "right" ? "items-end text-right" : "items-start"}`}>
      <span className="truncate text-[15px] font-semibold" style={{ color }}>
        {teamName}
      </span>
      <span className={`text-[12px] text-muted ${MONO}`}>
        {`${soulsText} · `}
        {alive ?? 0}{__dlnsSiteText("frontend_components.TimelineHeader_alive")}</span>
      <span className="flex items-baseline gap-1.5">
        <span className="font-valve-pulp text-[44px] font-bold leading-none" style={{ color }}>
          {kills ?? 0}
        </span>
        <span className={LABEL}>{__dlnsSiteText("frontend_components.TimelineHeader_Kills")}</span>
      </span>
    </div>
  );
}

/**
 * "5 min apart" from a gap in seconds, or null when the spacing is unknown. No "~": the
 * site's display font draws it much like a minus sign.
 */
export function snapshotSpacing(intervalS) {
  const seconds = Number(intervalS);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds < 90 ? `${Math.round(seconds)}s apart` : `${Math.round(seconds / 60)} min apart`;
}

/**
 * Where the souls on this tab come from. Snapshot souls are real values but stale by up
 * to a gap, so the badge says so -- and the hover text says how to get per-second ones.
 */
function SoulsSourceBadge({ source, intervalS }) {
  if (source === "demo") {
    return (
      <span
        className="rounded border border-border-light px-1.5 py-0.5 text-[11px] text-muted"
        title={__dlnsSiteText("frontend_components.TimelineHeader_Souls_assists_and_fight_stats_are_read_from_t")}
      >{__dlnsSiteText("frontend_components.TimelineHeader_Souls_every_second")}</span>
    );
  }
  if (source !== "snapshot") return null;
  const spacing = snapshotSpacing(intervalS);
  return (
    <span
      className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-200"
      title={
        "This match's replay hasn't been parsed, so souls come from the stats snapshots" +
        (spacing ? `, taken ${spacing}` : "") +
        ". Each figure is the latest snapshot at or before the playhead, not a per-second value."
      }
    >{__dlnsSiteText("frontend_components.TimelineHeader_Souls_snapshots")}{spacing ? `, ${spacing}` : ""}
    </span>
  );
}

/**
 * The tug bar: a 240px track whose fill grows from the centre towards the side that is
 * ahead, scaled so the biggest lead in the match fills half the bar.
 */
function TugBar({ lead, scale, teamNames }) {
  const share = Math.min(100, (Math.abs(lead) / Math.max(scale, 1)) * 100);
  const leader = lead > 0 ? 0 : 1;
  return (
    <div
      className="relative h-1.5 w-[240px] overflow-hidden rounded-full bg-panel"
      title={`${teamNames[leader] || (leader === 0 ? "Amber" : "Sapphire")} soul lead`}
    >
      <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px bg-border-lighter" />
      <span
        className="absolute inset-y-0 rounded-full transition-[width] duration-300 motion-reduce:transition-none"
        style={{
          width: `${share / 2}%`,
          left: leader === 0 ? `${50 - share / 2}%` : "50%",
          backgroundColor: TEAM_STROKE[leader],
        }}
      />
    </div>
  );
}

/** One turning point: when, how big, and who came out ahead. */
function TurningPointChip({ point, active, teamName, onSelect, onHover }) {
  const color = TEAM_STROKE[point.team] ?? "#94a3b8";
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() => onSelect?.(point)}
      onMouseEnter={onHover ? () => onHover(point) : undefined}
      onMouseLeave={onHover ? () => onHover(null) : undefined}
      onFocus={onHover ? () => onHover(point) : undefined}
      onBlur={onHover ? () => onHover(null) : undefined}
      title={`Soul lead swung ${formatCompact(point.swingSouls)} to ${teamName} between ${clock(point.startS)} and ${clock(point.endS)}`}
      className={`flex h-[30px] items-center gap-2 rounded-full border py-0 pl-2.5 pr-3 text-[12px] transition-colors ${
        active
          ? "border-accent-border-strong bg-accent-bg-strong"
          : "border-border-light bg-card hover:border-border-lighter"
      }`}
    >
      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      <span className={`text-muted ${MONO}`}>{clock(point.endS)}</span>
      <span className="font-semibold text-primary">+{formatCompact(point.swingSouls)}{__dlnsSiteText("frontend_components.TimelineHeader_swing")}</span>
      <span className="font-semibold" style={{ color: TEAM_TEXT[point.team] ?? color }}>{__dlnsSiteText("frontend_components.TimelineHeader_to")}{teamName}
      </span>
    </button>
  );
}

export default function TimelineHeader({
  teamNames = [],
  scores = { 0: 0, 1: 0 },
  souls = null,
  lead = null,
  maxLead = 0,
  alive = [0, 0],
  t = 0,
  durationS = null,
  meta = null,
  turningPoints = [],
  spoilerSafe = false,
  onToggleSpoiler = null,
  onSelectTurningPoint = null,
  onHoverTurningPoint = null,
  // "demo" (per second), "snapshot" (stats snapshots only) or null (no soul data).
  soulsSource = "demo",
  // With snapshots: `snapshotInfo` at the clock -- { asOfS, firstS, intervalS }.
  snapshot = null,
  className = "",
}) {
  const [copied, setCopied] = useState(false);
  const [chipsRevealed, setChipsRevealed] = useState(false);
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copyLink = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set("t", matchTimeParam(t));
    try {
      await navigator.clipboard.writeText(url.toString());
    } catch {
      // The clipboard is unavailable over plain http or when the browser denies it.
      // Leave the button alone rather than claiming a copy that did not happen.
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  const teamName = (team) => teamNames[team] || (team === 0 ? "Amber" : "Sapphire");

  // The bar is scaled to the biggest lead the match ever had, so a chip and the bar
  // agree about what "a big swing" means.
  const scale = Math.max(maxLead, 1);
  const even = lead == null || Math.abs(lead) < EVEN_LEAD_SOULS;
  const leader = even ? null : lead > 0 ? 0 : 1;
  const chipsHidden = spoilerSafe && !chipsRevealed;
  const snapshots = soulsSource === "snapshot";
  // Snapshots get the row too, to say why there are no chips.
  const showTurningPoints = snapshots || turningPoints.length > 0 || souls == null;

  return (
    <div className={`rounded-lg border border-border bg-table px-4 py-3.5 ${className}`}>
      {/* Section label, match meta and the two actions. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className={LABEL}>{__dlnsSiteText("frontend_components.TimelineHeader_Timeline")}</span>
        {meta ? <span className={`text-[12px] text-muted ${MONO}`}>{meta}</span> : null}
        <SoulsSourceBadge source={soulsSource} intervalS={snapshot?.intervalS ?? null} />
        <div className="ml-auto flex items-center gap-2">
          {onToggleSpoiler ? (
            <Button
              size="xs"
              variant="ghost"
              aria-pressed={spoilerSafe}
              onClick={() => onToggleSpoiler(!spoilerSafe)}
              title={
                spoilerSafe
                  ? __dlnsSiteText("frontend_components.TimelineHeader_Spoiler_safe_is_on_turning_points_stay_hidden")
                  : __dlnsSiteText("frontend_components.TimelineHeader_Turn_spoiler_safe_on_to_hide_results_while_yo")
              }
            >{__dlnsSiteText("frontend_components.TimelineHeader_Spoiler_safe")}{spoilerSafe ? __dlnsSiteText("frontend_components.TimelineHeader_on") : __dlnsSiteText("frontend_components.TimelineHeader_off")}
            </Button>
          ) : null}
          <Button size="xs" onClick={copyLink} title={__dlnsSiteText("frontend_components.TimelineHeader_Copy_a_link_that_opens_at_this_moment")}>
            {copied ? __dlnsSiteText("frontend_components.TimelineHeader_Copied_t_value1", { value1: `${matchTimeParam(t)}` }) : __dlnsSiteText("frontend_components.TimelineHeader_Copy_link_at_value1", { value1: `${clock(t)}` })}
          </Button>
        </div>
      </div>

      {/* The scoreline, the lead and the tug bar. */}
      <div className="mt-3 grid items-center gap-5" style={{ gridTemplateColumns: "1fr 300px 1fr" }}>
        <TeamScore
          team={0}
          teamName={teamName(0)}
          kills={scores?.[0]}
          souls={souls?.[0]}
          alive={alive[0]}
        />

        <div className="flex flex-col items-center gap-1.5">
          <span className={`font-valve-oracle text-[13px] font-bold text-secondary ${MONO}`}>
            {clock(t)} / {clock(durationS)}
          </span>
          {lead == null ? (
            <span className="text-[12px] text-muted">
              {snapshots && snapshot?.firstS != null
                ? __dlnsSiteText("frontend_components.TimelineHeader_No_souls_snapshot_yet_first_at_value1", { value1: `${clock(snapshot.firstS)}` })
                : __dlnsSiteText("frontend_components.TimelineHeader_No_soul_data_for_this_match")}
            </span>
          ) : (
            <>
              <span
                className="font-valve-pulp text-[26px] font-bold leading-none"
                style={{ color: leader == null ? "var(--color-muted)" : TEAM_TEXT[leader] }}
              >
                {even ? __dlnsSiteText("frontend_components.TimelineHeader_Even") : formatCompact(Math.abs(lead))}
              </span>
              <span className="text-[11px] text-muted">
                {even ? __dlnsSiteText("frontend_components.TimelineHeader_Souls_level") : __dlnsSiteText("frontend_components.TimelineHeader_value1_soul_lead", { value1: `${teamName(leader)}` })}
                {snapshots && snapshot?.asOfS != null ? __dlnsSiteText("frontend_components.TimelineHeader_value1_snapshot", { value1: `${clock(snapshot.asOfS)}` }) : ""}
              </span>
              <TugBar lead={lead} scale={scale} teamNames={teamNames} />
            </>
          )}
        </div>

        <TeamScore
          team={1}
          teamName={teamName(1)}
          kills={scores?.[1]}
          souls={souls?.[1]}
          alive={alive[1]}
          align="right"
        />
      </div>

      {/* Turning points: the biggest lead swings, or why there are none. */}
      {showTurningPoints ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
          <span className={LABEL}>{__dlnsSiteText("frontend_components.TimelineHeader_Turning_points")}</span>
          {snapshots ? (
            <span className="text-[12px] text-muted">{__dlnsSiteText("frontend_components.TimelineHeader_Turning_points_need_souls_every_second_from_a")}</span>
          ) : souls == null ? (
            <span className="text-[12px] text-muted">{__dlnsSiteText("frontend_components.TimelineHeader_Turning_points_need_soul_snapshots_which_were")}</span>
          ) : chipsHidden ? (
            <>
              <span className="text-[12px] text-muted">{__dlnsSiteText("frontend_components.TimelineHeader_Hidden_while_spoiler_safe_is_on")}</span>
              <Button size="xs" variant="ghost" onClick={() => setChipsRevealed(true)}>{__dlnsSiteText("frontend_components.TimelineHeader_Show_anyway")}</Button>
            </>
          ) : (
            turningPoints.map((point) => (
              <TurningPointChip
                key={point.startS}
                point={point}
                teamName={teamName(point.team)}
                active={t >= point.startS && t <= point.endS + TURNING_POINT_ACTIVE_GRACE_S}
                onSelect={onSelectTurningPoint}
                onHover={onHoverTurningPoint}
              />
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
