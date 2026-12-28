import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import OverlayStatus from "./OverlayStatus";

describe("anonymous overlay status", () => {
  it("shows a distinct expired graphic with a recovery action", () => {
    const html = renderToStaticMarkup(<OverlayStatus expired />);
    expect(html).toContain("Overlay Expired");
    expect(html).toContain("72 hours");
    expect(html).toContain('href="/overlays"');
    expect(html).toContain('role="alert"');
  });
  it("warns when a link was close to expiry and has been renewed", () => {
    const html = renderToStaticMarkup(<OverlayStatus nearExpiry />);
    expect(html).toContain("close to expiring");
    expect(html).toContain("renewed");
    expect(html).not.toContain("Overlay Expired");
  });
});
