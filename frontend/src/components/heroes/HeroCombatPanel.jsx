import { siteText as __dlnsSiteText } from "../../utils/siteText.js";
import React from "react";
import Panel from "../player/Panel";
import { formatInteger } from "../../utils/format";
import { formatPercent } from "../../utils/heroPages";

const DASH = "—";

/** The Combat & Economy cells, in the design's order. */
const CELLS = [
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Kills"), key: "kills", digits: 1 },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Deaths"), key: "deaths", digits: 1, lower: true },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Assists"), key: "assists", digits: 1 },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Last_hits"), key: "last_hits", digits: 1 },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Denies"), key: "denies", digits: 1 },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Hit"), key: "hit_pct", percent: true },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Objective_dmg"), key: "obj_damage", integer: true },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Healing"), key: "healing", integer: true },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Pings_game"), key: "pings", digits: 1 },
  { label: __dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Avg_level"), key: "level", digits: 1 },
];

function formatCell(cell, value) {
  if (value == null) return DASH;
  if (cell.percent) return formatPercent(value);
  if (cell.integer) return formatInteger(value);
  return Number(value).toFixed(cell.digits);
}

/**
 * Combat & Economy: per-game averages, each against the league average. A missing
 * stat reads "—" rather than a fake zero.
 */
function HeroCombatPanel({ combat, league }) {
  return (
    <Panel title={__dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Combat_Economy")} subtitle={__dlnsSiteText("frontend_components_heroes.HeroCombatPanel_Per_game_averages_vs_the_league_average_hero")}>
      <div
        className="grid gap-2"
        style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}
      >
        {CELLS.map((cell) => {
          const value = combat?.[cell.key];
          const average = league?.[cell.key];
          const diff = value != null && average != null ? value - average : null;
          const good = diff == null ? null : cell.lower ? diff < 0 : diff > 0;
          return (
            <div
              key={cell.key}
              className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-table px-3 py-2.5"
            >
              <span
                title={cell.label}
                className="truncate text-[11px] uppercase tracking-[.05em] text-dim"
              >
                {cell.label}
              </span>
              <span className="font-valve-oracle text-[22px] leading-none text-primary">
                {formatCell(cell, value)}
              </span>
              <span className="whitespace-nowrap text-[12px] text-dim">{__dlnsSiteText("frontend_components_heroes.HeroCombatPanel_avg")}{formatCell(cell, average)}{" "}
                <span
                  className={`font-semibold ${
                    good == null ? "" : good ? "text-success" : "text-danger-text"
                  }`}
                >
                  {diff == null
                    ? ""
                    : `${diff >= 0 ? "+" : "−"}${formatCell(cell, Math.abs(diff))}`}
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

export default HeroCombatPanel;
