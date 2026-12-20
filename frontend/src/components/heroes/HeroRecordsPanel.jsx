import { siteText as __dlnsSiteText } from "../../utils/siteText.js";
import React from "react";
import { Link } from "react-router-dom";
import Panel from "../player/Panel";
import { clockDuration } from "../../utils/heroPages";
import { formatInteger as groupInteger } from "../../utils/format";

const ROWS = [
  ["highest_damage", __dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Highest_damage"), (value) => groupInteger(value)],
  ["most_kills", __dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Most_kills"), (value) => String(value)],
  ["most_healing", __dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Most_healing"), (value) => groupInteger(value)],
  ["fastest_win", __dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Fastest_win"), (value) => clockDuration(value)],
];

/** Records: the best single games on this hero, each linking to its match. */
function HeroRecordsPanel({ records }) {
  const present = ROWS.filter(([key]) => records?.[key]);

  return (
    <Panel title={__dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Records")} subtitle={__dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Best_single_games_on_this_hero")}>
      <div className="flex flex-col">
        {present.map(([key, label, format]) => {
          const record = records[key];
          return (
            <div
              key={key}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-t border-border py-2.5"
            >
              <span className="text-[12px] uppercase tracking-[.05em] text-dim">{label}</span>
              <Link
                to={`/match/${record.match_id}`}
                className="row-span-2 self-center whitespace-nowrap text-[13px] no-underline"
              >
                #{record.match_id} →
              </Link>
              <span className="min-w-0 truncate text-[14px]">
                <span className="font-valve-oracle text-[18px] font-semibold text-primary">
                  {format(record.value)}
                </span>
                <span className="text-muted"> · {record.persona_name ?? __dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Unknown")}</span>
              </span>
            </div>
          );
        })}
        {present.length === 0 && <p className="text-[13px] text-dim">{__dlnsSiteText("frontend_components_heroes.HeroRecordsPanel_Adding_Soon")}</p>}
      </div>
    </Panel>
  );
}

export default HeroRecordsPanel;
