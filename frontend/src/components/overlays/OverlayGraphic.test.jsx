import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import OverlayGraphic from "./OverlayGraphic";
import { normalizeConfig } from "./overlayModel";

describe("overlay graphic", () => {
  it("renders a transparent-friendly, compact score with manual labeling", () => {
    const html = renderToStaticMarkup(<OverlayGraphic config={normalizeConfig({ mode: "score", teamA: "A", teamB: "B", scoreA: 2, scoreB: 1, layout: "compact" })} />);
    expect(html).toContain("obs-compact");
    expect(html).toContain("Manually controlled score");
    expect(html).toContain(">2</strong>");
    expect(html).toContain(">1</strong>");
    expect(html).not.toContain("checkerboard");
  });
  it("hides unselected fields and distinguishes no data from zero", () => {
    const html = renderToStaticMarkup(<OverlayGraphic config={normalizeConfig({ mode: "player", player: "Someone", fields: ["hero"] })} />);
    expect(html).toContain("Most-played hero");
    expect(html).toContain("No recorded data");
    expect(html).not.toContain("Recorded games");
    expect(html).not.toContain("Last 5");
  });
  it("renders match and player metrics and live status without claiming unavailable is offline", () => {
    const match = renderToStaticMarkup(<OverlayGraphic config={normalizeConfig({ mode: "match", metrics: ["kills"] })} data={{ match: { teams: "A vs B", kills: "6" } }} />);
    expect(match).toContain("A vs B");
    expect(match).toContain("6");
    const player = renderToStaticMarkup(<OverlayGraphic config={normalizeConfig({ mode: "playerStats", player: "P", metrics: ["games"] })} data={{ performance: { games: 0 } }} />);
    expect(player).toContain(">0</strong>");
    const live = renderToStaticMarkup(<OverlayGraphic config={normalizeConfig({ mode: "live" })} data={{ live: { state: "unavailable", label: "STATUS UNAVAILABLE" } }} />);
    expect(live).toContain("STATUS UNAVAILABLE");
    expect(live).not.toContain("OFFLINE");
  });
  it("renders a duplicated ticker track for seamless scrolling", () => {
    const html = renderToStaticMarkup(<OverlayGraphic config={normalizeConfig({ mode: "ticker", text: "NIGHT SHIFT" })} />);
    expect(html.match(/NIGHT SHIFT/g)).toHaveLength(2);
    expect(html).toContain('aria-hidden="true"');
  });
});
