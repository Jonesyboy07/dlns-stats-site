import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../utils/siteText.js", () => ({
  siteText: (key) => key === "frontend_components_heroes.HeroRecordsPanel_Highest_damage"
    ? "Damage record"
    : key,
}));

import HeroRecordsPanel from "./HeroRecordsPanel";

describe("HeroRecordsPanel", () => {
  it("uses localized choice labels while retaining record keys and player data", () => {
    const records = {
      highest_damage: { value: 12345, match_id: 678, persona_name: "Example player" },
    };
    const markup = renderToStaticMarkup(
      <MemoryRouter><HeroRecordsPanel records={records} /></MemoryRouter>,
    );
    expect(markup).toContain("Damage record");
    expect(markup).toContain("Example player");
    expect(markup).toContain('href="/match/678"');
  });
});
