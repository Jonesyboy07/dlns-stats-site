import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../utils/siteText.js", () => ({
  siteText: (key) => ({
    "frontend_components_stats.StatsFilterBar_All": "Every region",
    "frontend_components_stats.StatsFilterBar_All_regions": "All-region label",
  })[key] ?? key,
}));

import StatsFilterBar from "./StatsFilterBar";

describe("StatsFilterBar", () => {
  it("displays the translated choice while keeping All as the selected region", () => {
    const markup = renderToStaticMarkup(
      <StatsFilterBar weeks={[]} patches={[]} regions={["EU"]} range={null} region="All"
        defaultRange={() => null} />,
    );
    expect(markup).toContain('aria-label="All-region label" aria-pressed="true"');
    expect(markup).toContain(">Every region</button>");
    expect(markup).toContain('aria-label="EU" aria-pressed="false"');
  });
});
