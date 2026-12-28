import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SceneCanvas from "./SceneCanvas";
import { normalizeConfig } from "./overlayModel";

describe("scene canvas", () => {
  it("renders multiple elements and omits hidden elements outside the editor", () => {
    const scene = normalizeConfig({ mode: "scene", elements: [
      { id: "a", type: "score", config: { teamA: "Alpha", teamB: "Beta" } },
      { id: "b", type: "text", config: { text: "LIVE" } },
      { id: "c", type: "text", visible: false, config: { text: "Hidden" } },
    ] });
    const html = renderToStaticMarkup(<SceneCanvas scene={scene} />);
    expect(html).toContain("Alpha");
    expect(html).toContain("LIVE");
    expect(html).not.toContain("Hidden");
    expect(html).not.toContain("scene-grid");
    expect(renderToStaticMarkup(<SceneCanvas scene={scene} editor grid />)).toContain("Hidden");
  });
});
