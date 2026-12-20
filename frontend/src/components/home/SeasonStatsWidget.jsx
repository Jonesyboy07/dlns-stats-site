import { siteText as __dlnsSiteText } from "../../utils/siteText.js";
import React from "react";
import { Link } from "react-router-dom";
import Widget from "./Widget";

/**
 * SeasonStatsWidget — placeholder for the season totals panel.
 *
 * The real Series / Matches / Players aggregates are still being scoped, so
 * this deliberately renders an empty state rather than numbers that would go
 * stale or mislead.
 */
export default function SeasonStatsWidget() {
  return (
    <Widget title={__dlnsSiteText("frontend_components_home.SeasonStatsWidget_This_Season")}>
      <p className="text-sm text-muted leading-relaxed">{__dlnsSiteText("frontend_components_home.SeasonStatsWidget_Season_totals_are_being_reworked")}</p>
      <p className="mt-1 text-xs text-dim">{__dlnsSiteText("frontend_components_home.SeasonStatsWidget_Check_back_soon")}</p>
      <Link
        to="/stats"
        className="mt-3 inline-block text-[12px] font-semibold text-accent-light hover:text-accent transition-colors"
      >{__dlnsSiteText("frontend_components_home.SeasonStatsWidget_Browse_site_stats")}</Link>
    </Widget>
  );
}
