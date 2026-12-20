import { siteText as __dlnsSiteText } from "../utils/siteText.js";
import React, { useEffect, useState } from "react";

const OPTOUT_KEY = "dlns_analytics_optout";

function browserSignals() {
  return navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true;
}

export default function Privacy() {
  const [optedOut, setOptedOut] = useState(false);
  const [signal, setSignal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setSignal(browserSignals());
    let local = false;
    try {
      local = localStorage.getItem(OPTOUT_KEY) === "1";
    } catch {
      /* storage unavailable */
    }
    setOptedOut(local);
    fetch("/api/a/status", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((s) => {
        if (s.optedOut) setOptedOut(true);
      })
      .catch(() => {});
  }, []);

  const toggle = async (next) => {
    setSaving(true);
    setError("");
    try {
      try {
        if (next) localStorage.setItem(OPTOUT_KEY, "1");
        else localStorage.removeItem(OPTOUT_KEY);
      } catch {
        /* the cookie below still applies */
      }
      const res = await fetch(next ? "/api/a/optout" : "/api/a/optin", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      setOptedOut(next);
    } catch (err) {
      setError(err.message || "Could not save your choice.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-panel text-white p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <header>
          <h1 className="text-3xl font-bold">{__dlnsSiteText("frontend_pages.Privacy_Privacy_analytics")}</h1>
          <p className="text-slate-300 mt-2">{__dlnsSiteText("frontend_pages.Privacy_This_site_counts_page_views_with_its_own_simple_anal")}</p>
        </header>

        <section className="rounded-xl border border-slate-700/50 bg-slate-900/40 p-6 space-y-3">
          <h2 className="text-xl font-semibold">{__dlnsSiteText("frontend_pages.Privacy_Your_choice")}</h2>
          {signal ? (
            <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-emerald-200 text-sm">{__dlnsSiteText("frontend_pages.Privacy_Your_browser_is_sending_Do_Not_Track_or_Global_Priva")}</p>
          ) : null}
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              className="h-5 w-5 accent-purple-500"
              checked={optedOut}
              disabled={saving}
              onChange={(e) => toggle(e.target.checked)}
            />
            <span>{__dlnsSiteText("frontend_pages.Privacy_Don_t_count_my_visits")}</span>
          </label>
          <p className="text-sm text-slate-400">{__dlnsSiteText("frontend_pages.Privacy_Saved_with_one_small_first_party_preference_cookie")}<code>{__dlnsSiteText("frontend_pages.Privacy_dlns_optout")}</code>{__dlnsSiteText("frontend_pages.Privacy_1_year_and_a_matching_browser_setting_It_contains_no")}</p>
          {error ? <p className="text-sm text-red-300">{error}</p> : null}
        </section>

        <section className="rounded-xl border border-slate-700/50 bg-slate-900/40 p-6 space-y-3">
          <h2 className="text-xl font-semibold">{__dlnsSiteText("frontend_pages.Privacy_What_we_collect")}</h2>
          <ul className="list-disc pl-5 space-y-2 text-slate-300">
            <li>{__dlnsSiteText("frontend_pages.Privacy_The_page_you_viewed_no_query_string_the_date_the_web")}</li>
            <li>{__dlnsSiteText("frontend_pages.Privacy_A_count_of_unique_visitors_per_day_This_uses_a_one_w")}</li>
          </ul>
        </section>

        <section className="rounded-xl border border-slate-700/50 bg-slate-900/40 p-6 space-y-3">
          <h2 className="text-xl font-semibold">{__dlnsSiteText("frontend_pages.Privacy_What_we_don_t_collect")}</h2>
          <p className="text-slate-300">{__dlnsSiteText("frontend_pages.Privacy_Tracking_cookies_IP_addresses_user_agents_account_or")}</p>
        </section>

        <section className="rounded-xl border border-slate-700/50 bg-slate-900/40 p-6 space-y-3">
          <h2 className="text-xl font-semibold">{__dlnsSiteText("frontend_pages.Privacy_Why_and_for_how_long")}</h2>
          <p className="text-slate-300">{__dlnsSiteText("frontend_pages.Privacy_To_see_which_parts_of_the_site_are_used_legitimate_i")}</p>
        </section>
      </div>
    </div>
  );
}
