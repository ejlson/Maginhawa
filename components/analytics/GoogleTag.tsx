"use client";

import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import {
  ADS_ID,
  GA_ID,
  readConsent,
  subscribeConsent,
  type ConsentCategories,
} from "@/lib/consent";

/* ── GOOGLE'S TAG, SERVING TWO PRODUCTS UNDER TWO SEPARATE CONSENTS ──
 *
 * This file was components/Analytics.tsx and loaded GA4 alone. It now also
 * carries the Google Ads conversion tag, and the merge is not tidiness:
 *
 * ⚠️ GA4 AND GOOGLE ADS SHARE ONE gtag.js AND MUST NOT HAVE TWO. Both are
 * configured through the same `window.dataLayer` and the same `gtag()`
 * function. Loading the library twice — once "for analytics" and once "for
 * ads" — redefines gtag over a dataLayer that already has queued commands,
 * and the classic symptom is conversions that fire intermittently or
 * pageviews that double-count. One <Script>, two `config` calls.
 *
 * ── BUT THE TWO CONSENTS ARE STILL SEPARATE ──
 * That shared library is exactly why Consent Mode exists. The tag may be
 * loaded because the reader accepted analytics, while ads storage stays
 * denied — so what gets loaded and what gets PERMITTED are two different
 * questions here:
 *
 *   load gtag at all   ← (analytics AND GA_ID) OR (marketing AND ADS_ID)
 *   analytics_storage  ← analytics
 *   ad_storage etc.    ← marketing
 *   config GA_ID       ← analytics
 *   config ADS_ID      ← marketing
 *
 * Nothing is requested from Google until at least one of the two is
 * granted. UK PECR governs the act of writing to the device and wants
 * consent BEFORE it, not a promise to behave once the script is running —
 * so the common "load with defaults denied" pattern is deliberately not
 * used. The `default: denied` line below still runs, one tick before the
 * update, so that any future Google product added here starts denied
 * rather than silently on.
 */
declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

/* Module-level, not state: gtag's `config` must run once per PAGE LOAD. A
   second GA4 config sends a second page_view, so a reader who turns
   analytics off and on again on /privacy must only get a consent update. */
let gaConfigured = false;
let adsConfigured = false;

/* ── EXPIRING GA4'S COOKIES ON WITHDRAWAL ──
 * _ga and _ga_<container> are first-party cookies on this site's domain, so
 * the site can remove them itself; asking the reader to clear them in their
 * browser would make withdrawing harder than giving. gtag sets them on the
 * widest domain it is allowed to (cookie_domain "auto"), which is not always
 * the host minus "www." (a preview on a workers.dev subdomain, say), so each
 * is expired on the host and every parent domain; the browser ignores the
 * ones it could never have set. */
function clearAnalyticsCookies() {
  if (!GA_ID) return;
  const names = ["_ga", `_ga_${GA_ID.replace(/^G-/, "")}`];
  const parts = window.location.hostname.split(".");
  const domains = parts.slice(0, -1).map((_, i) => parts.slice(i).join("."));
  for (const name of names) {
    document.cookie = `${name}=; Max-Age=0; path=/`;
    for (const d of domains) document.cookie = `${name}=; Max-Age=0; path=/; domain=.${d}`;
  }
}

export default function GoogleTag() {
  /* null until the effect has read storage — localStorage does not exist
     during the static export, so seeding state from it would render a
     <Script> on the client's first pass that the server did not, which is a
     hydration mismatch. */
  const [consent, setConsent] = useState<ConsentCategories | null>(null);
  /* Whether analytics was ON earlier in this page load. Cookies are expired
     only on a real on → off change: on the first render consent is still
     null, and clearing then would wipe a consenting reader's _ga on every
     page load, so GA would count them as a new visitor each time. */
  const analyticsWasOn = useRef(false);

  useEffect(() => {
    setConsent(readConsent());
    return subscribeConsent(setConsent);
  }, []);

  const analyticsOn = Boolean(consent?.analytics && GA_ID);
  const adsOn = Boolean(consent?.marketing && ADS_ID);
  const loadTag = analyticsOn || adsOn;

  /* ⚠️ SET UP IN AN EFFECT, NOT AN INLINE <Script id>. next/script runs an
     inline script with a given id once per page load, so a reader who
     withdraws and then grants again in the same visit would get nothing.
     The effect runs on every change, and gtag's queue (`dataLayer`) is set
     up before gtag.js arrives, which reads it on load.

     PAGE VIEWS ARE GA4'S OWN. `config` sends the first page_view, and
     Enhanced Measurement's "page changes based on browser history events"
     (on by default) counts each client-side navigation. A hand-sent
     page_view as well would count every route twice — this site shares its
     GA4 property with the group's other sites, which rely on that setting.
     If it is ever turned off in GA, route changes stop being counted. */
  useEffect(() => {
    const flags = window as unknown as Record<string, unknown>;
    /* Google's documented kill switch: gtag.js stays loaded after a
       withdrawal until the next page load, and this stops it sending. */
    if (GA_ID) flags[`ga-disable-${GA_ID}`] = !analyticsOn;

    if (loadTag && typeof window.gtag !== "function") {
      window.dataLayer = window.dataLayer || [];
      window.gtag = function gtag() {
        // eslint-disable-next-line prefer-rest-params
        window.dataLayer!.push(arguments);
      };
      window.gtag("js", new Date());
      window.gtag("consent", "default", {
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
        analytics_storage: "denied",
      });
    }

    window.gtag?.("consent", "update", {
      analytics_storage: analyticsOn ? "granted" : "denied",
      ad_storage: adsOn ? "granted" : "denied",
      ad_user_data: adsOn ? "granted" : "denied",
      ad_personalization: adsOn ? "granted" : "denied",
    });

    if (analyticsOn && !gaConfigured) {
      gaConfigured = true;
      /* Signals and ad personalisation off IN CODE, so the privacy notice's
         "not enabled" does not depend on a GA admin setting. */
      window.gtag!("config", GA_ID, {
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      });
    }
    if (adsOn && !adsConfigured) {
      adsConfigured = true;
      window.gtag!("config", ADS_ID);
    }

    if (!analyticsOn && analyticsWasOn.current) clearAnalyticsCookies();
    analyticsWasOn.current = analyticsOn;
  }, [analyticsOn, adsOn, loadTag]);

  if (!loadTag) return null;

  /* The id in the library URL is only the FIRST product; both are configured
     explicitly above, so it does not matter which one names the request —
     but it has to be one we have consent for. */
  const bootId = analyticsOn ? GA_ID : ADS_ID;

  return (
    <Script
      id="google-tag-src"
      strategy="afterInteractive"
      src={`https://www.googletagmanager.com/gtag/js?id=${bootId}`}
    />
  );
}

/* ── TRACKING A BOOKING CLICK ──
 * The reason to measure this site at all is to learn how many readers leave
 * for OpenTable, SevenRooms or a venue's own site; a pageview count cannot
 * answer it. Call from a venue link's onClick.
 *
 * A no-op without consent, because window.gtag only exists once the script
 * above has mounted — so any component may call it without knowing anything
 * about consent state. */
export function trackOutboundClick(venue: string, destination: string) {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return;
  window.gtag("event", "outbound_click", { venue, destination, outbound: true });
}
