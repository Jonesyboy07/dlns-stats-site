import React from "react";

export default function OverlayStatus({ expired = false, nearExpiry = false }) {
  if (expired) return <section className="obs-status obs-status-expired" role="alert">
    <span>DLNS STATS / OVERLAY STATUS</span>
    <h1>Overlay Expired</h1>
    <p>This anonymous overlay was inactive for 72 hours. Create a new link, or sign in to save an overlay that does not expire.</p>
    <a href="/overlays">Open the Overlay Studio ↗</a>
  </section>;
  if (nearExpiry) return <aside className="obs-status obs-status-warning" role="status">
    <strong>This anonymous overlay was close to expiring.</strong> It has been renewed. Sign in to save an overlay that does not expire.
  </aside>;
  return null;
}
