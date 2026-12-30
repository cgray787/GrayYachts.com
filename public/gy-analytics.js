/*
 * PostHog for the public site and /sell: one file, one place for the settings.
 *
 * PROJECT_KEY is the public project key (it starts with phc_ and is meant to be
 * visible in the page). While it is empty nothing loads and nothing is sent.
 *
 * What never goes to PostHog: anything typed in a form, seller names, contact
 * details, boat answers and photos (class "ph-no-capture" on /sell), the client
 * portal, login and password pages, and address parameters other than ad tags.
 */
(function () {
  "use strict";
  var PROJECT_KEY = "phc_vBtsgWE93VjPsDes9vCxLX5PkfCtJAPipN56JaxQmqXo";
  var API_HOST = "https://us.i.posthog.com";
  // Session replay films visits. Off until Connor decides (privacy page first).
  var RECORD_SESSIONS = false;

  var PRIVATE = /^\/(portal|login|auth|reset-password|forgot-password|api)(\/|$)/;
  var KEEP = /^(utm_[a-z]+|gclid|gbraid|wbraid|fbclid)$/i;

  function isPrivate() { return PRIVATE.test(location.pathname); }

  function cleanUrl(value) {
    if (typeof value !== "string" || !/^https?:/i.test(value)) return value;
    try {
      var url = new URL(value);
      // Only this site's addresses are known to be safe to keep in full.
      if (url.host !== location.host) return url.origin + "/";
      if (PRIVATE.test(url.pathname)) return url.origin + "/private";
      Array.from(url.searchParams.keys()).forEach(function (key) {
        if (!KEEP.test(key)) url.searchParams.delete(key);
      });
      url.hash = "";
      return url.toString();
    } catch (e) { return undefined; }
  }

  function clean(value, depth) {
    if (typeof value === "string") return cleanUrl(value);
    if (!value || typeof value !== "object" || depth > 5) return value;
    if (Array.isArray(value)) return value.map(function (v) { return clean(v, depth + 1); });
    var out = {};
    Object.keys(value).forEach(function (key) { out[key] = clean(value[key], depth + 1); });
    return out;
  }

  // Runs on every event. The site changes pages without reloading, so a visit
  // that moves on to the login or portal is dropped here.
  function beforeSend(event) {
    if (!event || isPrivate()) return null;
    if (event.event === "$snapshot") return RECORD_SESSIONS ? event : null;
    ["properties", "$set", "$set_once"].forEach(function (part) {
      if (event[part]) event[part] = clean(event[part], 0);
    });
    return event;
  }

  if (!/^phc_\w+$/.test(PROJECT_KEY) || isPrivate()) return;
  if (!/(^|\.)grayyachts\.com$/.test(location.hostname)) return; // not from previews

  // PostHog's own loader, unchanged: https://posthog.com/docs/libraries/js
  !function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],Object.defineProperty(u,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e}}),Object.defineProperty(u.people,"toString",{configurable:!0,enumerable:!0,writable:!0,value:function(){return u.toString(1)+".people (stub)"}}),o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagResult isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
  window.posthog.init(PROJECT_KEY, {
    api_host: API_HOST,
    defaults: "2026-08-30",
    person_profiles: "identified_only", // and nobody is ever identified
    disable_session_recording: !RECORD_SESSIONS,
    session_recording: { maskAllInputs: true },
    before_send: beforeSend
  });
})();
