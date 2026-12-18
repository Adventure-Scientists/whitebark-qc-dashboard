/* Tracking Whitebark Pine data quality dashboard (built from the M-PROVE dashboard).
 * Sign-in: ArcGIS OAuth 2.0 (authorization code + PKCE). Every read and edit runs
 * as the signed-in person, so the feature service's sharing and editing settings
 * decide what they can see and change. Nothing here can delete records.
 *
 * Layout: Map / Table / Charts views, a filter panel that slides in from the left,
 * and a large record popup with previous / next arrows.
 */
require([
  "esri/config",
  "esri/identity/OAuthInfo",
  "esri/identity/IdentityManager",
  "esri/portal/Portal",
  "esri/request",
  "esri/Map",
  "esri/views/MapView",
  "esri/layers/GraphicsLayer",
  "esri/Graphic",
  "esri/widgets/BasemapToggle",
  "esri/layers/FeatureLayer",
  "esri/layers/GeoJSONLayer",
], (esriConfig, OAuthInfo, esriId, Portal, esriRequest, EsriMap, MapView, GraphicsLayer, Graphic, BasemapToggle, FeatureLayer, GeoJSONLayer) => {
  const C = window.QC_CONFIG;
  const I = window.QC_I18N, t = I.t;
  const FL = window.QC_FORM_LABELS || { fields: {}, choices: {} };
  const SHARING = C.portalUrl + "/sharing";
  const SYSTEM = new Set(["CreationDate", "Creator", "EditDate", "Editor"]);
  const QCX = C.qcExtraFields || [];
  const L = C.surveyLayerId;

  // ---------- how a record is laid out in the popup ----------
  // Short labels keep the layout tidy; the form's full question shows on hover.
  // Any field on the layer that isn't listed here goes in "Older form questions".
  const SECTIONS = [
    { key: "overview", title: "Observation", fields: [
      ["record_type", "Record type"], ["date_time", "Date & time"], ["trail_geography_name", "Site / trail"],
      ["id_confidence", "ID confidence"], ["confidence_reasons", "Why they're confident", "wide"],
    ] },
    { key: "volunteer", title: "Volunteer & trip", fields: [
      ["volunteer_name", "Volunteer"], ["volunteer_id", "Volunteer ID"], ["other_volunteer_count", "Other volunteers along"],
      ["miles_hiked", "Miles searched"], ["miles_hiked_project_area", "Miles in project area"], ["last_observation", "Last record of the trip"],
      ["snow_on_ground", "Snow on ground"], ["snow_depth", "Snow depth"], ["snow_depth_units", "Snow depth units"],
    ] },
    { key: "tree", title: "The tree", tree: true, fields: [
      ["single_or_group", "Single or multi-stem"], ["dbh", "Trunk diameter (DBH)"], ["tree_height", "Height"],
      ["tree_count", "Whitebark within 50 ft"], ["nearby_tree_description", "Nearby trees", "wide"],
      ["slope_direction", "Slope faces"], ["accessibility_notes", "Distance to trail or road"],
    ] },
    { key: "health", title: "Tree health", tree: true, fields: [
      ["flagged_branches", "How much is dead"], ["blister_rust", "Blister rust signs", "wide"], ["canker_count", "Cankers"],
      ["mountain_pine_beetle", "Mountain pine beetle", "wide"], ["dwarf_mistletoe_presence", "Dwarf mistletoe"],
    ] },
    { key: "cones", title: "Cones & regeneration", tree: true, fields: [
      ["cone_conelet_presence", "Cones or conelets"], ["cone_count", "Cones on tree"], ["conlet_count", "Conelets on tree"],
      ["additional_cone_producing_trees", "Nearby trees with cones", "wide"], ["aditional_cone_count", "Cones per nearby tree"],
      ["sapling_count", "Saplings nearby", "wide"],
    ] },
    { key: "notes", title: "Notes", fields: [["additional_notes", "Notes", "wide"], ["adventure_report", "Adventure report", "wide"]] },
    { key: "place", title: "Location", fields: [
      ["national_forest", "National forest"], ["ranger_district", "Ranger district"], ["wilderness_area", "Wilderness"],
      ["elevation", "Elevation (m)"],
      ["horizontal_accuracy", "GPS accuracy (m)"], ["latitude", "Latitude"], ["longitude", "Longitude"],
      ["seed_zone", "Seed zone"], ["conservation_area", "Conservation area"], ["management_unit", "Management unit"],
    ] },
    { key: "data", title: "iNaturalist & cleaned values", collapsed: true, fields: [
      ["inaturalist_upload_status", "iNaturalist upload"], ["inaturalist_id_status", "iNaturalist ID"],
      ["blister_rust_cleaned", "Blister rust (cleaned)"], ["mountain_pine_beetle_cleaned", "Beetle (cleaned)"],
      ["cone_conelet_presence_cleaned", "Cones (cleaned)"],
    ] },
  ];
  const REVIEW_LABELS = { id_verified_by: "ID verified by", data_flag_reason: "Review notes" };
  // Lila's Data Check Status as the page's own two states (blank = not checked).
  const qcKey = (v) => (v === C.qcApprove ? "Approved" : v === C.qcReject ? "Not Approved" : "");
  // Fields that are calculated from the point; changed only by moving it.
  const LOCKED = new Set([...(C.readOnlyFields || []), "latitude", "longitude"]);

  const S = {
    bounds: {},
    showBounds: { forest: true, wilderness: true },
    // The simple legend (WPEF page) has no On / Off switch: boundaries stay on, each
    // layer has its own checkbox.
    boundsOn: !!C.simpleLegend || localStorage.getItem("wbp-qc-bounds") !== "off",
    user: null,
    svc: null,
    meta: null,
    records: [],
    byOid: new Map(),
    order: [], // oids in the current view order (filters + table sort): prev / next follow it
    edits: {}, // oid -> {field: value}
    moves: {}, // oid -> {x, y}
    showBlank: new Set(), // popup sections showing their unanswered questions (kept while moving between records)
    moving: false,
    sort: { key: "date", desc: true },
    qcOn: false,
    tab: "map",
    modal: null, // oid shown in the popup
    modalIdx: 0,
    editMode: false,
    photoIdx: 0,
    pendingNav: null, // action waiting on "save or discard?"
  };

  const $ = (sel) => document.querySelector(sel);
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const pretty = (code) => String(code ?? "").replace(/_/g, " ");
  const fromForm = (entry) => entry && (entry[I.lang] || entry.en);
  const choiceName = (field, code, fallback) => fromForm((FL.choices[field] || {})[code]) || fallback;
  const statusName = (q) => (I.has("status_" + q) ? t("status_" + q) : pretty(q));
  const photoName = (k) => (I.has("photo_" + k) ? t("photo_" + k) : pretty(k));
  const typeName = (v) => (I.has("type_" + v) ? t("type_" + v) : v || "");
  const multi = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
  const numOrNull = (v) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));
  const blank = (v) => v == null || String(v).trim() === "";
  const fmtInt = (n) => Number(n).toLocaleString("en-US");

  // ---------- time zone helpers ----------
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone: C.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const niceDtf = new Intl.DateTimeFormat("en-US", { timeZone: C.timeZone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const niceDf = new Intl.DateTimeFormat("en-US", { timeZone: C.timeZone, month: "short", day: "numeric", year: "numeric" });
  function parts(ms) {
    const o = {};
    for (const p of dtf.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
    return o;
  }
  function tzOffset(ms) {
    const p = parts(ms);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  }
  const pad = (n) => String(n).padStart(2, "0");
  function localDate(ms) {
    if (ms == null) return "";
    const p = parts(ms);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  }
  function localDateTime(ms) {
    if (ms == null) return "";
    const p = parts(ms);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
  }
  function localToUtc(str) {
    if (!str) return null;
    const [d, tm = "00:00"] = str.split("T");
    const [y, m, da] = d.split("-").map(Number);
    const [h, mi] = tm.split(":").map(Number);
    const guess = Date.UTC(y, m - 1, da, h, mi);
    return guess - tzOffset(guess - tzOffset(guess));
  }
  const niceDate = (ms) => (ms == null ? "" : niceDf.format(new Date(ms)));
  const niceDateTime = (ms) => (ms == null ? "" : niceDtf.format(new Date(ms)));
  const isDateTimeField = (f) => /time/i.test(f.name);

  // ---------- requests ----------
  async function rest(url, query = {}, method = "auto") {
    const r = await esriRequest(url, { query: { f: "json", ...query }, method, responseType: "json" });
    if (r.data && r.data.error) throw new Error(r.data.error.message || "Request failed");
    return r.data;
  }
  async function queryAll() {
    const out = [];
    const page = Math.min(S.meta.maxRecordCount || 1000, 2000);
    let offset = 0;
    for (;;) {
      const d = await rest(`${C.serviceUrl}/${L}/query`, {
        where: "1=1", outFields: "*", returnGeometry: true, outSR: 4326,
        orderByFields: S.meta.objectIdField, resultOffset: offset, resultRecordCount: page,
      });
      out.push(...d.features);
      if (!d.exceededTransferLimit || !d.features.length) break;
      offset += d.features.length;
    }
    return out;
  }
  // Attachment lists in batches of object IDs; the photos load only when a record is opened.
  async function attachmentsFor(oids) {
    const m = new Map();
    if (!S.meta.hasAttachments) return m;
    const batches = [];
    for (let i = 0; i < oids.length; i += 250) batches.push(oids.slice(i, i + 250));
    await Promise.all(batches.map(async (b) => {
      const d = await rest(`${C.serviceUrl}/${L}/queryAttachments`, { objectIds: b.join(",") }, "post");
      for (const g of d.attachmentGroups || []) m.set(g.parentObjectId, g.attachmentInfos);
    }));
    return m;
  }
  function token() {
    const c = esriId.findCredential(C.serviceUrl) || esriId.findCredential(SHARING);
    return c ? c.token : "";
  }
  const attUrl = (oid, attId) => {
    const tk = token();
    return `${C.serviceUrl}/${L}/${oid}/attachments/${attId}` + (tk ? `?token=${encodeURIComponent(tk)}` : "");
  };

  // ---------- sign-in ----------
  esriConfig.portalUrl = C.portalUrl;
  if (C.appId) {
    esriId.registerOAuthInfos([
      new OAuthInfo({ appId: C.appId, portalUrl: C.portalUrl, popup: false, flowType: "authorization-code" }),
    ]);
  }
  async function init() {
    if (C.anonymousPreview) return start(); // local testing against a public view only
    try {
      await esriId.checkSignInStatus(SHARING);
      await start();
    } catch (e) {
      showSignin(C.appId ? null : () => t("signin_no_app"));
    }
  }
  function showSignin(msg) {
    $("#loading").hidden = true;
    $("#signin").hidden = false;
    $("#workspace").hidden = true;
    $("#signin-msg").textContent = msg ? msg() : "";
    $("#signin-btn").disabled = !C.appId;
  }
  $("#signin-btn").addEventListener("click", () => {
    esriId.getCredential(SHARING).then(start).catch((e) => showSignin(() => e.message));
  });
  async function start() {
    if (!C.anonymousPreview) {
      const portal = new Portal({ url: C.portalUrl, authMode: "immediate" });
      await portal.load();
      S.user = portal.user;
    } else {
      S.user = { username: "preview", fullName: "Preview (no sign-in)" };
    }
    renderUser();
    $("#signin").hidden = true;
    $("#loading").hidden = false;
    try {
      await loadData();
    } catch (e) {
      showSignin(() => t("signin_no_data", { user: S.user.username, error: e.message }));
      $("#signin-btn").disabled = true;
      return;
    }
    $("#loading").hidden = true;
    $("#workspace").hidden = false;
    $("#tabs").hidden = false;
    showTab(S.tab);
  }
  $("#user").addEventListener("click", (e) => {
    if (e.target.id !== "signout") return;
    if (dirtyCount() && !confirm(t("confirm_signout"))) return;
    esriId.destroyCredentials();
    location.reload();
  });
  function renderUser() {
    if (S.user) $("#user").innerHTML = `<span>${esc(S.user.fullName || S.user.username)}</span>${C.anonymousPreview ? "" : `<button id="signout">${esc(t("sign_out"))}</button>`}`;
  }

  // ---------- tabs ----------
  const TABS = ["map", "table", "charts"];
  S.tab = TABS.find((k) => location.hash === "#" + k) || "map";
  function showTab(tab) {
    S.tab = tab;
    $("#view-map").hidden = tab !== "map";
    $("#view-table").hidden = tab !== "table";
    $("#charts").hidden = tab !== "charts";
    $("#tip").hidden = true;
    document.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    document.querySelectorAll("[data-views]").forEach((b) => (b.hidden = !b.dataset.views.split(" ").includes(tab)));
    history.replaceState(null, "", location.pathname + location.search + "#" + tab);
    if (tab === "map") initMap();
    render();
  }
  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (b && b.dataset.tab !== S.tab) showTab(b.dataset.tab);
  });

  // ---------- data ----------
  async function loadData() {
    await readEditState();
    S.meta = await rest(`${C.serviceUrl}/${L}`);
    S.fieldsBy = new Map(S.meta.fields.map((f) => [f.name, f]));
    S.qcOn = S.fieldsBy.has(C.qcField);
    $("#fp-wpef").hidden = !S.fieldsBy.has(C.wpefField) || C.wpefField === C.qcField;
    $("#fp-type").hidden = !!C.presenceOnly;
    const oidF = S.meta.objectIdField;
    const feats = await queryAll();
    const att = await attachmentsFor(feats.map((f) => f.attributes[oidF]));
    S.records = feats.map((f) => ({
      oid: f.attributes[oidF],
      attr: f.attributes,
      geom: f.geometry,
      photos: att.get(f.attributes[oidF]) || [],
      issues: [],
    }));
    for (const r of S.records) derive(r);
    S.byOid = new Map(S.records.map((r) => [r.oid, r]));
    computeAllIssues();
    fillFilters();
    renderEditState();
  }
  // Season, region and forest are worked out once per load (and after a save).
  function derive(r) {
    const a = r.attr, d = localDate(a.date_time);
    r.date = d;
    r.season = (C.seasons.find((s) => d && (!s.from || d >= s.from) && (!s.to || d <= s.to)) || {}).key || "";
    const forest = String(a.national_forest || "").trim();
    r.forest = forest;
    const fr1 = C.region1Forests.some((n) => forest.startsWith(n));
    if (forest) r.region = fr1 ? "r1" : /Klamath|Shasta|Six Rivers|Modoc|Inyo|Humboldt/i.test(forest) ? "other" : "r6";
    else if (hasLocation(r)) r.region = !inProjectArea(r) ? "other" : C.region1Test(r.geom.x, r.geom.y) ? "r1" : "r6";
    else r.region = "other";
    r.qc = qcKey(a[C.qcField]);
    r.wpef = String(a[C.wpefField] || "").trim();
    r.health = treeHealth(a);
  }

  // ---------- editing switch ----------
  const ADMIN_URL = C.serviceUrl.replace("/rest/services/", "/rest/admin/services/");
  const EDIT_CAPS = "Query,Update,Editing", READ_CAPS = "Query";
  async function readEditState() {
    S.svc = await rest(C.serviceUrl, { _: Date.now() });
    const lyr = await rest(`${C.serviceUrl}/${L}`, { _: Date.now() });
    S.canEdit = !C.anonymousPreview && /Update/.test(S.svc.capabilities || "") && /Update/.test(lyr.capabilities || "");
  }
  const isEditAdmin = () => !!S.user && (C.editAdmins || []).includes(S.user.username);
  function renderEditState() {
    const el = $("#edit-state");
    if (!S.svc) { el.hidden = true; return; }
    el.hidden = false;
    el.className = "edit-state " + (S.canEdit ? "on" : "off");
    el.innerHTML = `<span>${esc(t(S.canEdit ? "edit_on" : "edit_off"))}</span>` +
      (isEditAdmin() ? `<button type="button" id="edit-switch">${esc(t(S.canEdit ? "edit_turn_off" : "edit_turn_on"))}</button>` : "");
  }
  $("#edit-state").addEventListener("click", async (e) => {
    if (e.target.id !== "edit-switch") return;
    const turnOn = !S.canEdit;
    if (!turnOn && dirtyCount() && !confirm(t("confirm_reload"))) return;
    if (!confirm(t(turnOn ? "edit_confirm_on" : "edit_confirm_off"))) return;
    e.target.disabled = true;
    try {
      const r = await esriRequest(`${ADMIN_URL}/updateDefinition`, {
        method: "post", responseType: "json",
        query: { f: "json", async: false, updateDefinition: JSON.stringify({ capabilities: turnOn ? EDIT_CAPS : READ_CAPS }) },
      });
      if (r.data && r.data.error) throw new Error(r.data.error.message || "Request failed");
      if (r.data && r.data.success === false) throw new Error("ArcGIS refused the change");
      if (!turnOn) clearEdits();
      await readEditState();
      if (S.canEdit !== turnOn) throw new Error(t("edit_not_applied"));
      toast(t(turnOn ? "edit_now_on" : "edit_now_off"));
    } catch (err) {
      toast(t("edit_failed", { error: err.message }), true);
      try { await readEditState(); } catch (e2) { /* keep last known state */ }
    }
    renderEditState();
    render();
    renderModal();
  });

  // ---------- automatic checks ----------
  function km(a, b) {
    const R = 6371, r = Math.PI / 180;
    const dLat = (b.y - a.y) * r, dLon = (b.x - a.x) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.y * r) * Math.cos(b.y * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function computeAllIssues() {
    // Possible duplicates: same volunteer, same day, both Presence, within duplicateM.
    const groups = {};
    for (const r of S.records) {
      const a = r.attr;
      if (a.record_type !== "Presence" || !hasLocation(r) || !a.volunteer_id) continue;
      (groups[`${a.volunteer_id}|${r.date}`] ||= []).push(r);
    }
    const dups = new Map();
    for (const g of Object.values(groups)) {
      if (g.length < 2) continue;
      for (const r of g) {
        const near = g.filter((o) => o !== r && km(r.geom, o.geom) * 1000 < C.checks.duplicateM).map((o) => o.oid);
        if (near.length) dups.set(r.oid, near);
      }
    }
    for (const r of S.records) r.issues = issuesFor(r, dups.get(r.oid) || []);
  }
  const RUST_SIGNS = ["swollen_zone", "rodent_mammal_chewing", "roughened_bark", "old_cankers", "sporulating_cankers"];
  const MPB_SIGNS = ["pin_holes_in_tree_trunk", "pitch_tubes", "frass", "galleries_under_bark"];
  const HEALTHY = "Live, healthy tree, no flagged branches";
  // Tree health flags for the counts under the toolbar and the Tree health filter.
  // Only Presence records are trees. "Signs" = the volunteer said yes or ticked a sign.
  function treeHealth(a) {
    if (a.record_type !== "Presence") return null;
    const rust = multi(a.blister_rust), mpb = multi(a.mountain_pine_beetle), cones = multi(a.cone_conelet_presence);
    return {
      rust: rust.includes("yes") || rust.some((x) => RUST_SIGNS.includes(x)),
      mpb: mpb.includes("yes") || mpb.some((x) => MPB_SIGNS.includes(x)),
      dieback: !!a.flagged_branches && a.flagged_branches !== HEALTHY,
      cones: cones.includes("Cones"),
      conelets: cones.includes("Conelets"),
    };
  }
  function issuesFor(r, dupOids) {
    const a = r.attr, out = [];
    const add = (level, key, vars = {}) => out.push({ level, key, text: () => t(key, vars) });
    const now = Date.now();
    const type = a.record_type;

    if (a.date_time == null) add("error", "i_date_missing");
    else if (a.date_time > now + 864e5) add("error", "i_date_future");
    else {
      if (a.CreationDate && a.date_time > a.CreationDate + 864e5)
        add("error", "i_date_after_submit", { days: Math.floor((a.date_time - a.CreationDate) / 864e5) });
      if (r.date < C.checks.earliestDate) add("warn", "i_date_early", { date: C.checks.earliestDate });
    }
    if (!hasLocation(r)) add("error", "i_no_location");
    else if (!inProjectArea(r)) add("warn", "i_outside");
    if (!type) add("error", "i_type_missing");
    if (!a.volunteer_id && "volunteer_id" in a) add("warn", "i_volunteer_missing");
    // The hourly field-data-sync job fills names from Salesforce by volunteer ID. Still blank
    // a couple of hours after submission means the ID isn't on any Salesforce Contact.
    else if (a.volunteer_id && "volunteer_name" in a && blank(a.volunteer_name) && a.CreationDate && now - a.CreationDate > 2 * 3600e3)
      add("warn", "i_volunteer_unknown", { id: a.volunteer_id });

    const acc = numOrNull(a.horizontal_accuracy);
    if (acc != null && acc > C.checks.maxAccuracyM) add("warn", "i_accuracy", { m: Math.round(acc), max: C.checks.maxAccuracyM });
    const el = numOrNull(a.elevation);
    if (el != null && el !== 0) {
      if (el < C.checks.minElevationM) add("warn", "i_elev_low", { m: Math.round(el) });
      else if (el > C.checks.maxElevationM) add("warn", "i_elev_high", { m: Math.round(el) });
    }
    if (type === "Presence") {
      const kw = new Set(r.photos.map((p) => p.keywords));
      const missing = C.presencePhotos.filter((k) => !kw.has(k));
      if (missing.length === C.presencePhotos.length && !kw.has("wbp_needle_photo")) add("error", "i_no_photos");
      else for (const k of missing) if (!(k === "fascicle_photo" && kw.has("wbp_needle_photo"))) add("warn", "i_photo_missing", { photo: photoName(k).toLowerCase() });
      if (/^not/i.test(a.id_confidence || "")) add("warn", "i_low_conf", { conf: a.id_confidence });
      const cones = multi(a.cone_conelet_presence);
      if (cones.includes("Cones") && !a.cone_count) add("warn", "i_cones_no_count");
      if (cones.includes("Conelets") && !a.conlet_count) add("warn", "i_conelets_no_count");
      if ((cones.includes("Cones") || cones.includes("Conelets")) && cones.includes("I_dont_see_any")) add("warn", "i_cones_contradict");
      const rust = multi(a.blister_rust);
      if (rust.includes("no_evidence_of_blister_rust") && rust.some((x) => RUST_SIGNS.includes(x))) add("warn", "i_rust_contradict");
      const mpb = multi(a.mountain_pine_beetle);
      if (mpb.includes("no_evidence") && mpb.some((x) => MPB_SIGNS.includes(x))) add("warn", "i_mpb_contradict");
    }
    if (type === "Absence" && (a.dbh || a.flagged_branches || a.tree_height)) add("warn", "i_absence_tree");
    if (a.snow_on_ground === "yes" && blank(a.snow_depth)) add("warn", "i_snow_depth");
    if (dupOids.length) add("warn", "i_dup", { m: C.checks.duplicateM, list: dupOids.join(", #") });
    return out;
  }
  const counts = (r) => ({
    errors: r.issues.filter((i) => i.level === "error").length,
    warns: r.issues.filter((i) => i.level === "warn").length,
  });

  // ---------- filters ----------
  const volunteerOf = (a) => a.volunteer_name || (a.volunteer_id ? `Volunteer #${a.volunteer_id}` : "");
  const FILTER_IDS = ["#f-text", "#f-season", "#f-region", "#f-forest", "#f-land", "#f-type", "#f-cones", "#f-health", "#f-from", "#f-to", "#f-review", "#f-wpef", "#f-issues"];
  function fillFilters() {
    const season = $("#f-season");
    if (!season.options.length) {
      season.innerHTML = `<option value="">All seasons</option>` +
        C.seasons.map((s) => `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join("");
      season.value = C.defaultSeason || "";
    }
    const keep = (sel, html) => { const cur = sel.value; sel.innerHTML = html; sel.value = cur; if (sel.value !== cur) sel.value = ""; };
    const forests = [...new Set(S.records.map((r) => r.forest).filter(Boolean))].sort();
    keep($("#f-forest"), `<option value="">All forests</option><option value="__none">${esc(t("forest_none"))}</option>` +
      forests.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join(""));
    const types = [...new Set(S.records.map((r) => r.attr.record_type).filter(Boolean))].sort((a, b) => (a === "Presence" ? -1 : b === "Presence" ? 1 : a.localeCompare(b)));
    keep($("#f-type"), `<option value="">All types</option>` + types.map((x) => `<option value="${esc(x)}">${esc(typeName(x))}</option>`).join(""));
  }
  const fv = (id) => $(id).value;
  function filtered() {
    const season = fv("#f-season"), region = fv("#f-region"), forest = fv("#f-forest"), type = fv("#f-type");
    const from = fv("#f-from"), to = fv("#f-to"), review = fv("#f-review"), issues = fv("#f-issues");
    const land = fv("#f-land"), cones = fv("#f-cones"), health = fv("#f-health"), wpef = fv("#f-wpef");
    const text = fv("#f-text").trim().toLowerCase().replace(/^#/, "");
    return S.records.filter((r) => {
      const a = r.attr, c = counts(r);
      if (season && r.season !== season) return false;
      if (region && r.region !== region) return false;
      if (forest === "__none" ? r.forest : forest && r.forest !== forest) return false;
      if (type && a.record_type !== type) return false;
      // Land: from the national_forest and wilderness_area fields (filled hourly from the
      // location). A point in a wilderness inside a national forest counts as both.
      if (land) {
        const inForest = !!r.forest, inWild = !blank(a.wilderness_area);
        if (land === "forest" && !inForest) return false;
        if (land === "wilderness" && !inWild) return false;
        if (land === "neither" && (inForest || inWild)) return false;
      }
      // Cones: a record with both counts under Cones and under Conelets.
      if (cones) {
        const c = multi(a.cone_conelet_presence);
        const has = { Cones: c.includes("Cones"), Conelets: c.includes("Conelets") };
        if ((cones === "Cones" || cones === "Conelets") && !has[cones]) return false;
        if (cones === "any" && !(has.Cones || has.Conelets)) return false;
        if (cones === "both" && !(has.Cones && has.Conelets)) return false;
        if (cones === "none" && !(c.includes("I_dont_see_any") || c.includes("no"))) return false;
        if (cones === "unable" && !c.includes("Unable_to_assess")) return false;
      }
      if (from && r.date < from) return false;
      if (to && r.date > to) return false;
      if (issues === "error" && !c.errors) return false;
      if (issues === "warn" && !c.errors && !c.warns) return false;
      if (issues === "clean" && (c.errors || c.warns)) return false;
      if (health && !(r.health && r.health[health])) return false;
      if (wpef === "unreviewed" ? r.wpef && r.wpef !== "Not Checked" : wpef && r.wpef !== wpef) return false;
      if (review === "unreviewed" && r.qc) return false;
      if ((review === "Approved" || review === "Not Approved") && r.qc !== review) return false;
      if (text) {
        const hay = [r.oid, a.volunteer_name, a.volunteer_id, a.trail_geography_name, a.additional_notes, a.adventure_report,
          a.data_flag_reason, r.forest, a.ranger_district, a.wilderness_area].join(" ").toLowerCase();
        if (!hay.includes(text)) return false;
      }
      return true;
    });
  }
  // Chips in the toolbar say what's filtered without opening the panel.
  const optText = (id) => { const s = $(id); return s.options && s.options[s.selectedIndex] ? s.options[s.selectedIndex].text : s.value; };
  function activeFilters() {
    const out = [];
    if (fv("#f-text").trim()) out.push({ ids: ["#f-text"], label: `“${fv("#f-text").trim()}”` });
    if (fv("#f-season")) out.push({ ids: ["#f-season"], label: optText("#f-season") });
    if (fv("#f-region")) out.push({ ids: ["#f-region"], label: optText("#f-region") });
    if (fv("#f-forest")) out.push({ ids: ["#f-forest"], label: optText("#f-forest").replace(/ National Forest$/, " NF") });
    if (fv("#f-land")) out.push({ ids: ["#f-land"], label: optText("#f-land") });
    if (fv("#f-type")) out.push({ ids: ["#f-type"], label: optText("#f-type") });
    if (fv("#f-cones")) out.push({ ids: ["#f-cones"], label: fv("#f-cones") === "none" || fv("#f-cones") === "unable" ? `Cones: ${optText("#f-cones").toLowerCase()}` : optText("#f-cones") });
    if (fv("#f-from") || fv("#f-to")) out.push({ ids: ["#f-from", "#f-to"], label: `${fv("#f-from") || "…"} – ${fv("#f-to") || "…"}` });
    if (fv("#f-health")) out.push({ ids: ["#f-health"], label: optText("#f-health") });
    if (fv("#f-review")) out.push({ ids: ["#f-review"], label: `${t("chip_review")}: ${optText("#f-review").toLowerCase()}` });
    if (fv("#f-wpef")) out.push({ ids: ["#f-wpef"], label: `WPEF: ${optText("#f-wpef").toLowerCase()}` });
    if (fv("#f-issues")) out.push({ ids: ["#f-issues"], label: optText("#f-issues") });
    return out;
  }
  function renderChips() {
    const act = activeFilters();
    $("#filter-count").hidden = !act.length;
    $("#filter-count").textContent = act.length;
    $("#chips").innerHTML = act.map((f, i) =>
      `<span class="chip">${esc(f.label)}<button type="button" data-chip="${i}" aria-label="Remove filter ${esc(f.label)}">×</button></span>`).join("");
    S.chipDefs = act;
  }
  $("#chips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-chip]");
    if (!b) return;
    for (const id of S.chipDefs[Number(b.dataset.chip)].ids) $(id).value = "";
    onFilterChange();
  });
  function onFilterChange() { S.refit = true; render(); }
  FILTER_IDS.forEach((id) => $(id).addEventListener("input", onFilterChange));
  function setPanel(open) {
    $("#filter-panel").hidden = !open;
    $("#workspace").classList.toggle("panel-open", open);
    $("#filter-btn").setAttribute("aria-expanded", String(open));
    if (open) setTimeout(() => $("#f-text").focus(), 50);
  }
  $("#filter-btn").addEventListener("click", () => setPanel($("#filter-panel").hidden));
  $("#fp-close").addEventListener("click", () => setPanel(false));
  $("#fp-done").addEventListener("click", () => setPanel(false));
  $("#fp-clear").addEventListener("click", () => { FILTER_IDS.forEach((id) => ($(id).value = "")); onFilterChange(); });

  // ---------- render the current view ----------
  function rowData(r) {
    const a = r.attr, c = counts(r);
    return {
      date: a.date_time || 0, oid: r.oid, type: a.record_type || "", volunteer: volunteerOf(a).toLowerCase(),
      forest: r.forest.replace(/ National Forest$/, ""), photos: r.photos.length,
      errors: c.errors, warns: c.warns, qc: r.qc,
    };
  }
  function render() {
    if (!S.meta) return;
    const list = filtered();
    const rows = list.map((r) => ({ r, d: rowData(r) }));
    const { key, desc } = S.sort;
    rows.sort((x, y) => (x.d[key] > y.d[key] ? 1 : x.d[key] < y.d[key] ? -1 : 0) * (desc ? -1 : 1));
    S.order = rows.map((x) => x.r.oid);
    renderChips();

    const withErr = list.filter((r) => counts(r).errors).length;
    const withWarn = list.filter((r) => !counts(r).errors && counts(r).warns).length;
    const reviewed = list.filter((r) => r.qc).length;
    $("#summary").innerHTML =
      `<span><b>${fmtInt(list.length)}</b> of ${fmtInt(S.records.length)} records</span>` +
      (withErr ? `<span class="s-err"><b>${fmtInt(withErr)}</b> with errors</span>` : "") +
      (withWarn ? `<span class="s-warn"><b>${fmtInt(withWarn)}</b> with warnings</span>` : "") +
      (S.qcOn ? `<span><b>${fmtInt(reviewed)}</b> checked</span>` : "");
    renderHealth(list);

    if (S.tab === "table") renderTable(rows);
    if (S.tab === "map") drawMap(list);
    if (S.tab === "charts" && window.QC_CHARTS)
      window.QC_CHARTS.render(list, { C, t, esc, localDate, counts, volunteerOf, typeName, filters: { from: fv("#f-from"), to: fv("#f-to") } });
  }

  // Tree health counts under the toolbar. Each one is a shortcut for its filter.
  const HEALTH_TILES = [
    ["rust", "Blister rust", "Trees where the volunteer said yes or ticked a blister rust sign", "#f-health", "rust"],
    ["mpb", "Mountain pine beetle", "Trees where the volunteer said yes or ticked a beetle sign (pin holes, pitch tubes, frass, galleries)", "#f-health", "mpb"],
    ["dieback", "Dieback", "Trees with flagged branches or part of the tree dead", "#f-health", "dieback"],
    ["cones", "Cones", "Trees with cones (some also have conelets)", "#f-cones", "Cones"],
    ["conelets", "Conelets", "Trees with conelets (some also have cones)", "#f-cones", "Conelets"],
  ];
  function renderHealth(list) {
    const trees = list.filter((r) => r.health);
    const pc = (n) => (trees.length ? Math.round((n / trees.length) * 100) : 0);
    $("#health").innerHTML = HEALTH_TILES.map(([k, label, tip, sel, val]) => {
      const n = trees.filter((r) => r.health[k]).length;
      const on = fv(sel) === val;
      return `<button type="button" class="h-tile h-${k} ${on ? "on" : ""}" data-health-sel="${sel}" data-health-val="${esc(val)}" aria-pressed="${on}" title="${esc(tip)}. Click to ${on ? "stop filtering" : "show only these"}.">
        <span class="h-n">${fmtInt(n)}</span><span class="h-name">${esc(label)}</span><span class="h-pc">${trees.length ? pc(n) + "%" : ""}</span></button>`;
    }).join("");
  }
  $("#health").addEventListener("click", (e) => {
    const b = e.target.closest("[data-health-sel]");
    if (!b) return;
    const s = $(b.dataset.healthSel);
    s.value = s.value === b.dataset.healthVal ? "" : b.dataset.healthVal;
    onFilterChange();
  });

  // ---------- table ----------
  const qcCls = (q) => (q === "Approved" ? "approved" : q === "Not Approved" ? "needs_fix" : "");
  function renderTable(rows) {
    document.querySelectorAll("th[data-sort]").forEach((th) => {
      th.classList.toggle("sorted", th.dataset.sort === S.sort.key);
      th.classList.toggle("desc", th.dataset.sort === S.sort.key && S.sort.desc);
    });
    const pill = (n, cls) => `<span class="pill ${n ? cls : "zero"}">${n}</span>`;
    $("#survey-table tbody").innerHTML = rows
      .map(({ r, d }) => `<tr data-oid="${r.oid}" class="${S.modal === r.oid ? "selected" : ""}">
        <td>${esc(niceDateTime(r.attr.date_time))}</td><td class="num">#${r.oid}</td><td>${typeIcon(r.attr.record_type)} ${esc(typeName(d.type))}</td>
        <td>${esc(volunteerOf(r.attr))}</td><td>${esc(d.forest)}</td>
        <td class="num">${d.photos}</td><td>${pill(d.errors, "err")}</td><td>${pill(d.warns, "warn")}</td>
        <td>${S.qcOn ? (d.qc ? `<span class="pill ${qcCls(d.qc)}">${esc(statusName(d.qc))}</span>` : `<span class="muted">Not checked</span>`) : "—"}</td></tr>`)
      .join("");
    showEmpty("#table-empty", rows.length);
  }

  // When nothing matches, say why and offer a way out instead of a blank page.
  // Common case: the season filter starts on the new season before it has records.
  function showEmpty(sel, n) {
    const el = $(sel);
    el.hidden = n > 0 || !S.records.length;
    if (el.hidden) return;
    const active = activeFilters();
    const seasonOnly = active.length === 1 && active[0].ids[0] === "#f-season";
    const elsewhere = seasonOnly ? S.records.length : 0;
    el.innerHTML = seasonOnly
      ? `<h3>No ${esc(optText("#f-season").replace(/\s*\(.*\)$/, ""))} records yet</h3>
         <p>All ${fmtInt(elsewhere)} records are from other seasons.</p>
         <div class="nr-actions"><button type="button" class="cta small" data-empty="all-seasons">Show all seasons</button></div>`
      : `<h3>No records match these filters</h3>
         <p>Try removing a filter, or clear them all.</p>
         <div class="nr-actions"><button type="button" class="cta small" data-empty="clear">Clear filters</button>
         <button type="button" class="secondary small" data-empty="open">Change filters</button></div>`;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-empty]");
    if (!b) return;
    if (b.dataset.empty === "all-seasons") $("#f-season").value = "";
    if (b.dataset.empty === "clear") FILTER_IDS.forEach((id) => ($(id).value = ""));
    if (b.dataset.empty === "open") return setPanel(true);
    onFilterChange();
  });
  document.querySelectorAll("th[data-sort]").forEach((th) =>
    th.addEventListener("click", () => {
      const k = th.dataset.sort;
      S.sort = { key: k, desc: S.sort.key === k ? !S.sort.desc : ["date", "oid", "errors", "warns", "photos"].includes(k) };
      render();
    }),
  );
  $("#survey-table tbody").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-oid]");
    if (tr) openRecord(Number(tr.dataset.oid));
  });

  // ---------- toolbar actions ----------
  $("#refresh-btn").addEventListener("click", async () => {
    if (dirtyCount() && !confirm(t("confirm_reload"))) return;
    clearEdits();
    await loadData();
    render();
    renderModal();
    toast(t("reloaded"));
  });
  function downloadCsv(lines, name) {
    const csv = lines.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  }
  $("#export-btn").addEventListener("click", () => {
    const lines = [["objectid", "date", "record_type", "volunteer", "national_forest", "review", "level", "issue"]];
    for (const r of filtered())
      for (const i of r.issues)
        lines.push([r.oid, localDateTime(r.attr.date_time), r.attr.record_type, volunteerOf(r.attr), r.forest, r.attr[C.qcField], i.level, i.text()]);
    downloadCsv(lines, "whitebark-qc-issues");
  });
  $("#export-all-btn").addEventListener("click", () => {
    const fields = S.meta.fields.map((f) => f.name);
    const lines = [[...fields, "latitude_wgs84", "longitude_wgs84", "season", "region", "errors", "warnings"]];
    for (const r of filtered()) {
      const c = counts(r);
      lines.push([...fields.map((f) => (S.fieldsBy.get(f).type === "esriFieldTypeDate" && r.attr[f] != null ? localDateTime(r.attr[f]) : r.attr[f])),
        r.geom ? r.geom.y : "", r.geom ? r.geom.x : "", r.season, r.region, c.errors, c.warns]);
    }
    downloadCsv(lines, "whitebark-records");
  });

  // ---------- map symbols ----------
  // Presence = little tree, Absence = X, anything else (old trip reports) = dot.
  // Colour = status: approved sage green, errors orange, warnings amber, otherwise white.
  // "Not approved" is charcoal on the light map and stone gray on the dark one, so it stays visible.
  const isDark = () => document.documentElement.getAttribute("data-theme") === "dark";
  const STATUS_LIGHT = { approved: "#6ca03c", error: "#e14a00", warn: "#e8b400", ok: "#fafbf9", notapproved: "#20211f" };
  const STATUS_COL_FOR = () => (isDark() ? { ...STATUS_LIGHT, notapproved: "#939393" } : STATUS_LIGHT);
  let STATUS_COL = STATUS_COL_FOR();
  function statusOf(r) {
    const c = counts(r);
    if (r.qc === "Approved") return "approved";
    if (r.qc === "Not Approved") return "notapproved";
    if (c.errors) return "error";
    if (c.warns) return "warn";
    return "ok";
  }
  const shape = (kind) => (kind === "Presence" ? "tree" : kind === "Absence" ? "x" : "dot");
  function iconSvg(kind, color, sel) {
    const ring = sel ? "#e14a00" : isDark() ? "#0a1006" : "#213515";
    const w = sel ? 2.2 : 1.4;
    if (kind === "tree")
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 28"><rect x="10.3" y="20" width="3.4" height="6.5" rx="0.8" fill="#5b3a1e" stroke="${ring}" stroke-width="${w * 0.7}"/>` +
        `<path d="M12 1.5 L18.5 10.5 H15.6 L20.5 17 H17 L21.5 22 H2.5 L7 17 H3.5 L8.4 10.5 H5.5 Z" fill="${color}" stroke="${ring}" stroke-width="${w}" stroke-linejoin="round"/></svg>`;
    if (kind === "x")
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><path d="M4 4 16 16M16 4 4 16" stroke="${ring}" stroke-width="${sel ? 7.5 : 6.5}" stroke-linecap="round"/>` +
        `<path d="M4 4 16 16M16 4 4 16" stroke="${color}" stroke-width="3.6" stroke-linecap="round"/></svg>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="6" fill="${color}" stroke="${ring}" stroke-width="${w * 1.2}"/></svg>`;
  }
  // Map points: plain circles coloured by record type. Presence is sage green; Absence
  // is a faint white so it stays in the background; old trip reports are small gray.
  // Errors and warnings aren't drawn (rings weren't colour-blind friendly); use the
  // Automatic checks filter. The open record is larger with an orange ring.
  const POINT = {
    tree: { rgb: [108, 160, 60], a: 0.8, size: 9 },
    x: { rgb: [250, 251, 249], a: 0.4, size: 7 },
    dot: { rgb: [147, 147, 147], a: 0.5, size: 6 },
  };
  const symCache = new Map();
  function symbolFor(kind, status, sel) {
    const k = `${kind}|${sel ? 1 : 0}|${isDark() ? "d" : "l"}`;
    if (!symCache.has(k)) {
      const p = POINT[kind];
      const base = isDark() ? [10, 16, 6] : [33, 53, 21];
      const outline = sel ? { color: [225, 74, 0, 1], width: 2.5 }
        : { color: [...base, kind === "tree" ? 0.55 : 0.3], width: 0.6 };
      symCache.set(k, { type: "simple-marker", style: "circle", color: [...p.rgb, sel ? 1 : p.a], size: sel ? p.size + 6 : p.size, outline });
    }
    return symCache.get(k);
  }
  const dotSvg = (kind) => {
    const p = POINT[kind];
    const stroke = isDark() ? "rgba(10,16,6,.6)" : "rgba(33,53,21,.45)";
    return `<img alt="" src="data:image/svg+xml;charset=UTF-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="${p.size / 2 + 0.5}" fill="rgba(${p.rgb},${p.a})" stroke="${stroke}" stroke-width="1"/></svg>`)}"/>`;
  };
  const typeIcon = (kind) => `<img class="ti" alt="" src="data:image/svg+xml;charset=UTF-8,${encodeURIComponent(iconSvg(shape(kind), kind === "Presence" ? "#6ca03c" : "#fafbf9", false))}"/>`;

  function renderLegend() {
    // One aligned column: [checkbox][symbol][label]; the point row leaves the checkbox
    // cell empty so all three symbols and labels line up.
    if (C.simpleLegend) {
      $("#map-legend").innerHTML = `<div class="lg-simple">
        <div class="lg-row"><span></span>${dotSvg("tree")}<span>${esc(t("lg_presence"))}</span></div>
        <label class="lg-row"><input type="checkbox" data-boundary="forest" ${S.showBounds.forest ? "checked" : ""}/><i class="lg-forest"></i><span>National forests</span></label>
        <label class="lg-row"><input type="checkbox" data-boundary="wilderness" ${S.showBounds.wilderness ? "checked" : ""}/><i class="lg-wild"></i><span>Wilderness areas</span></label></div>`;
      return;
    }
    $("#map-legend").innerHTML = `
      <div class="lg-group"><div class="lg-h">Record type</div>
        <div class="lg-row">${dotSvg("tree")}<span>${esc(t("lg_presence"))}</span></div>
${C.presenceOnly ? "" : `
        <div class="lg-row">${dotSvg("x")}<span>Absence</span></div>`}</div>

      <div class="lg-group lg-bounds ${S.boundsOn ? "" : "off"}">
        <div class="lg-h lg-h-switch">Boundaries
          <button type="button" class="switch" role="switch" aria-checked="${S.boundsOn}" data-bounds-switch title="${S.boundsOn ? "Hide boundaries so clicks only open records" : "Show boundaries; click one to count its records"}"><span>${S.boundsOn ? "On" : "Off"}</span></button></div>
        <label class="lg-row"><input type="checkbox" data-boundary="forest" ${S.showBounds.forest ? "checked" : ""} ${S.boundsOn ? "" : "disabled"}/><i class="lg-forest"></i><span>National forests</span></label>
        <label class="lg-row"><input type="checkbox" data-boundary="wilderness" ${S.showBounds.wilderness ? "checked" : ""} ${S.boundsOn ? "" : "disabled"}/><i class="lg-wild"></i><span>Wilderness areas</span></label></div>`;
  }
  function applyBoundsVisibility() {
    for (const [k, lyr] of Object.entries(S.bounds)) lyr.visible = S.boundsOn && S.showBounds[k];
    if (!S.boundsOn && S.view) S.view.closePopup();
  }
  $("#map-legend").addEventListener("change", (e) => {
    const k = e.target.dataset && e.target.dataset.boundary;
    if (!k) return;
    S.showBounds[k] = e.target.checked;
    applyBoundsVisibility();
  });
  $("#map-legend").addEventListener("click", (e) => {
    if (!e.target.closest("[data-bounds-switch]")) return;
    S.boundsOn = !S.boundsOn;
    localStorage.setItem("wbp-qc-bounds", S.boundsOn ? "on" : "off");
    applyBoundsVisibility();
    renderLegend();
  });

  // ---------- boundary layers ----------
  // Forest Service forests and national wilderness areas, outlined under the points.
  // Each layer's filter lists the names found on the filtered records, so picking
  // Okanogan-Wenatchee shows just that forest with its records.
  function boundaryStyle(kind) {
    const dark = isDark();
    if (kind === "forest")
      return {
        renderer: { type: "simple", symbol: { type: "simple-fill", color: [108, 160, 60, dark ? 0.1 : 0.08], outline: { color: [108, 160, 60, 0.85], width: 0.9 } } },
        labelingInfo: [{ labelExpressionInfo: { expression: "$feature.forestname" }, minScale: 3000000, labelPlacement: "always-horizontal",
          symbol: { type: "text", color: dark ? "#cfe3bb" : "#213515", haloColor: dark ? "#0a1006" : "#ffffff", haloSize: 1.5, font: { size: 11, weight: "bold" } } }],
      };
    const ink = dark ? [250, 251, 249] : [32, 33, 31];
    return {
      renderer: { type: "simple", symbol: { type: "simple-fill", style: "backward-diagonal", color: [...ink, 0.18], outline: { color: [...ink, 0.55], width: 0.8, style: "dash" } } },
      labelingInfo: [{ labelExpressionInfo: { expression: "$feature.NAME" }, minScale: 600000, labelPlacement: "always-horizontal",
        symbol: { type: "text", color: dark ? "#fafbf9" : "#20211f", haloColor: dark ? "#0a1006" : "#ffffff", haloSize: 1.5, font: { size: 10, style: "italic" } } }],
    };
  }
  function makeBoundaries() {
    for (const kind of ["forest", "wilderness"]) {
      const b = C.boundaries && C.boundaries[kind];
      if (!b) continue;
      const Layer = b.geojson ? GeoJSONLayer : FeatureLayer;
      S.bounds[kind] = new Layer({
        // The Forest Service layer only draws when zoomed far out by default; show it at every zoom.
        // Full address: the map library ignores the WPEF page's <base> for relative paths.
        url: new URL(b.url, document.baseURI).href, outFields: [b.nameField, ...(b.extraFields || [])], definitionExpression: "1=0", popupEnabled: false, minScale: 0, maxScale: 0,
        visible: S.boundsOn && S.showBounds[kind], title: kind, ...boundaryStyle(kind),
      });
    }
    return [S.bounds.forest, S.bounds.wilderness].filter(Boolean);
  }
  function restyleBoundaries() {
    for (const [kind, lyr] of Object.entries(S.bounds)) Object.assign(lyr, boundaryStyle(kind));
  }
  const sqlList = (names) => names.map((n) => `'${n.replace(/'/g, "''")}'`).join(",");
  function filterBoundaries(list) {
    const names = {
      forest: [...new Set(list.map((r) => r.forest).filter(Boolean))].sort(),
      wilderness: [...new Set(list.map((r) => String(r.attr.wilderness_area || "").trim()).filter(Boolean))].sort(),
    };
    for (const [kind, lyr] of Object.entries(S.bounds)) {
      const b = C.boundaries[kind];
      const hasRecs = names[kind].length ? `${b.nameField} IN (${sqlList(names[kind])})` : "";
      let where = hasRecs || "1=0";
      if (b.always) {
        // Forests: one picked in the filter shows alone; a region shows that region's
        // forests; otherwise every R1 / R6 forest plus any other forest with records.
        const forest = fv("#f-forest"), region = fv("#f-region");
        if (forest && forest !== "__none") where = `${b.nameField} = ${sqlList([forest])}`;
        else if (b.regions[region]) where = `${b.regionField} = '${b.regions[region]}'`;
        else if (region === "other" || forest === "__none") where = hasRecs || "1=0";
        else where = hasRecs ? `(${b.always}) OR ${hasRecs}` : b.always;
      }
      if (lyr.definitionExpression !== where) lyr.definitionExpression = where;
    }
  }

  // Click on a boundary: its name and how many presence / absence records are in it,
  // counted from the records' national_forest / wilderness_area (filled from the same
  // boundaries), in the current filter and in all records.
  const KIND_NAME = { wilderness: "Wilderness area", forest: "National forest" };
  function boundaryCounts(list, kind, name) {
    const inIt = (r) => (kind === "forest" ? r.forest : String(r.attr.wilderness_area || "").trim()) === name;
    const c = { pres: 0, abs: 0 };
    for (const r of list) if (inIt(r)) { if (C.presenceOnly || r.attr.record_type === "Presence") c.pres++; else if (r.attr.record_type === "Absence") c.abs++; }
    return c;
  }
  function showBoundaryPopup(hits, location) {
    const list = filtered(), filteredNow = list.length !== S.records.length;
    const seen = new Set();
    const items = hits
      .map((h) => ({ kind: Object.keys(S.bounds).find((k) => S.bounds[k] === h.graphic.layer), g: h.graphic }))
      .filter((x) => x.kind)
      .map((x) => ({ kind: x.kind, name: String(x.g.attributes[C.boundaries[x.kind].nameField] || "").trim(), pct: x.g.attributes.pct_of_forest }))
      .filter((x) => x.name && !seen.has(x.kind + x.name) && seen.add(x.kind + x.name))
      .sort((a, b) => (a.kind === "wilderness" ? -1 : 1) - (b.kind === "wilderness" ? -1 : 1));
    if (!items.length) return;
    const el = document.createElement("div");
    el.className = "bpop";
    el.innerHTML = items.map((x, i) => {
      const c = boundaryCounts(list, x.kind, x.name), all = boundaryCounts(S.records, x.kind, x.name);
      const line = (o) => C.presenceOnly ? `<b>${fmtInt(o.pres)}</b> records` : `<b>${fmtInt(o.pres)}</b> presence · <b>${fmtInt(o.abs)}</b> absence`;
      return `<div class="bp-item">
        <div class="bp-kind">${esc(KIND_NAME[x.kind])}${x.pct != null ? ` · above 5,000 ft (${x.pct}% of the forest)` : ""}</div>${i ? `<div class="bp-name">${esc(x.name)}</div>` : ""}
        <div class="bp-counts">${line(c)}${filteredNow ? ` <span class="muted">in the current filter</span>` : ""}</div>
        ${filteredNow ? `<div class="bp-all muted">All records: ${line(all)}</div>` : ""}
        ${all.pres + all.abs ? `<button type="button" class="linkish" data-bfilter="${x.kind}" data-name="${esc(x.name)}">Show only these records</button>` : ""}</div>`;
    }).join("");
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-bfilter]");
      if (!b) return;
      if (b.dataset.bfilter === "forest") $("#f-forest").value = b.dataset.name;
      else { $("#f-land").value = "wilderness"; $("#f-text").value = b.dataset.name; }
      S.view.closePopup();
      onFilterChange();
    });
    S.view.openPopup({ title: items[0].name, content: el, location });
  }

  // ---------- map view ----------
  function hasLocation(r) { return !!r.geom && r.geom.x != null && !(Math.abs(r.geom.x) < 0.001 && Math.abs(r.geom.y) < 0.001); }
  function inProjectArea(r) {
    const b = C.projectArea;
    return !b || (r.geom.x >= b.xmin && r.geom.x <= b.xmax && r.geom.y >= b.ymin && r.geom.y <= b.ymax);
  }
  function initMap() {
    if (S.view) return;
    renderLegend();
    S.gfx = new GraphicsLayer();
    S.view = new MapView({ container: "map", map: new EsriMap({ basemap: themedBasemap(), layers: [...makeBoundaries(), S.gfx] }), center: [-118, 46], zoom: 5,
      // Our click handler opens the boundary popup; the view's own would close it again.
      popupEnabled: false,
      popup: { dockEnabled: false, collapseEnabled: false, dockOptions: { buttonEnabled: false }, visibleElements: { actionBar: false, collapseButton: false } } });
    S.toggle = new BasemapToggle({ view: S.view, nextBasemap: "hybrid" });
    S.view.ui.add(S.toggle, "bottom-right");
    S.view.when(syncCalciteMode);
    // Records win over boundaries; with boundaries switched off, only records respond.
    S.view.on("click", async (e) => {
      const bounds = S.boundsOn ? Object.values(S.bounds).filter((l) => l.visible) : [];
      const hit = await S.view.hitTest(e, { include: [S.gfx, ...bounds] });
      const rec = hit.results.find((h) => h.graphic && h.graphic.layer === S.gfx && h.graphic.attributes && h.graphic.attributes.oid != null);
      if (rec) { S.view.closePopup(); openRecord(rec.graphic.attributes.oid); return; }
      const polys = hit.results.filter((h) => h.graphic && h.graphic.layer !== S.gfx);
      if (polys.length) showBoundaryPopup(polys, e.mapPoint);
      else S.view.closePopup();
    });
    // Hover: a small label so Lila can see what a point is before opening it.
    let busy = false;
    S.view.on("pointer-move", (e) => {
      if (busy) return;
      busy = true;
      S.view.hitTest(e, { include: [S.gfx] }).then((hit) => {
        busy = false;
        const g = hit.results[0] && hit.results[0].graphic;
        const r = g && g.attributes && S.byOid.get(g.attributes.oid);
        S.view.container.style.cursor = r ? "pointer" : "";
        const tip = $("#tip");
        if (!r) { tip.hidden = true; return; }
        const c = counts(r);
        tip.innerHTML = `<b>#${r.oid} · ${esc(typeName(r.attr.record_type))}</b><br>${esc(niceDate(r.attr.date_time))}${volunteerOf(r.attr) ? " · " + esc(volunteerOf(r.attr)) : ""}` +
          (c.errors || c.warns ? `<br>${c.errors} error(s), ${c.warns} warning(s)` : "");
        tip.hidden = false;
        tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, e.native.clientX + 14) + "px";
        tip.style.top = e.native.clientY + 16 + "px";
      }).catch(() => (busy = false));
    });
    S.view.on("pointer-leave", () => ($("#tip").hidden = true));
    S.refit = true;
  }
  function drawMap(list) {
    if (!S.gfx) return;
    S.gfx.removeAll();
    const mapped = list.filter(hasLocation);
    filterBoundaries(list);
    showEmpty("#map-empty", mapped.length);
    // Absences under presences; the open record on top.
    const rank = (r) => (r.oid === S.modal ? 3 : r.attr.record_type === "Presence" ? 2 : 1);
    const gs = [...mapped].sort((a, b) => rank(a) - rank(b)).map((r) => new Graphic({
      geometry: { type: "point", x: r.geom.x, y: r.geom.y, spatialReference: { wkid: 4326 } },
      attributes: { oid: r.oid },
      symbol: symbolFor(shape(r.attr.record_type), statusOf(r), r.oid === S.modal),
    }));
    S.gfx.addMany(gs);
    if (S.refit) {
      S.refit = false;
      const inArea = gs.filter((g) => inProjectArea(S.byOid.get(g.attributes.oid)));
      const target = inArea.length ? inArea : { type: "extent", ...C.projectArea, spatialReference: { wkid: 4326 } };
      S.view.when(() => S.view.goTo(target, { animate: false }).then(() => { if (S.view.zoom > 13) S.view.zoom = 13; }).catch(() => {}));
    }
  }

  // ---------- record popup ----------
  const dirtyCount = () => new Set([...Object.keys(S.edits), ...Object.keys(S.moves)]).size;
  const recordDirty = (oid) => !!(S.edits[oid] || S.moves[oid]);
  function clearEdits() { S.edits = {}; S.moves = {}; S.moving = false; S.pendingNav = null; }
  const current = (r, field) => (S.edits[r.oid] && field in S.edits[r.oid] ? S.edits[r.oid][field] : r.attr[field]);

  function openRecord(oid) {
    const go = () => {
      S.modal = oid;
      S.modalIdx = Math.max(0, S.order.indexOf(oid));
      S.editMode = false;
      S.photoIdx = 0;
      S.moving = false;
      $("#modal").hidden = false;
      document.body.classList.add("modal-open");
      $("#tip").hidden = true;
      renderModal(true);
      render();
    };
    guardLeave(go);
  }
  function closeRecord() {
    guardLeave(() => {
      S.modal = null;
      S.editMode = false;
      S.moving = false;
      $("#modal").hidden = true;
      document.body.classList.remove("modal-open");
      render();
    });
  }
  // Leaving a record with unsaved changes asks first, inside the popup.
  function guardLeave(action) {
    if (S.modal != null && recordDirty(S.modal)) { S.pendingNav = action; renderFoot(); return; }
    action();
  }
  function step(d) {
    if (!S.order.length) return;
    let i = S.order.indexOf(S.modal);
    if (i < 0) i = Math.min(S.modalIdx, S.order.length) - (d > 0 ? 1 : 0); // record left the filtered set after an edit
    const j = i + d;
    if (j < 0 || j >= S.order.length) return;
    openRecord(S.order[j]);
  }

  function renderModal(fresh) {
    const r = S.byOid.get(S.modal);
    if (!r) { $("#modal").hidden = true; document.body.classList.remove("modal-open"); return; }
    renderHead(r);
    renderPhotos(r);
    renderInfo(r);
    renderMoveBar(r);
    renderFoot();
    updateModalMap(r, fresh);
    if (fresh) $("#m-info").scrollTop = 0;
  }

  function renderHead(r) {
    const a = r.attr;
    const i = S.order.indexOf(r.oid);
    const pos = i >= 0 ? `${fmtInt(i + 1)} of ${fmtInt(S.order.length)}` : "Not in the current filter";
    const stKey = qcKey(current(r, C.qcField));
    const sub = [niceDateTime(a.date_time) && `${niceDateTime(a.date_time)} ${C.timeZoneLabel}`, volunteerOf(a), r.forest].filter(Boolean);
    const arrow = (dir, dis) => `<button type="button" class="icon-btn nav" data-act="${dir}" ${dis ? "disabled" : ""} title="${dir === "prev" ? "Previous record (←)" : "Next record (→)"}" aria-label="${dir === "prev" ? "Previous record" : "Next record"}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${dir === "prev" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"}"/></svg></button>`;
    $("#m-head").innerHTML = `
      <div class="m-title">
        <div class="m-title-row">${typeIcon(a.record_type)}<h2 id="m-title">${esc(typeName(a.record_type) || t("no_type"))} <span class="m-id">#${r.oid}</span></h2>
          ${S.qcOn ? `<span class="pill ${qcCls(stKey)} ${stKey ? "" : "unchecked"}">${esc(stKey ? statusName(stKey) : "Not checked")}</span>` : ""}</div>
        <div class="m-sub">${sub.map(esc).join('<span class="dot">·</span>')}</div>
      </div>
      <div class="m-nav">
        <span class="m-pos">${esc(pos)}</span>
        ${arrow("prev", i <= 0 && i !== -1)}${arrow("next", i >= S.order.length - 1)}
        <button type="button" class="icon-btn close" data-act="close" title="Close (Esc)" aria-label="Close">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`;
  }

  function renderPhotos(r) {
    const el = $("#m-photos");
    document.querySelector(".m-media").classList.toggle("no-photos", !r.photos.length);
    if (!r.photos.length) { el.innerHTML = `<div class="m-nophoto">${esc(t("no_photos"))}</div>`; return; }
    const order = (k) => { const i = ["tree_photo", "fascicle_photo", "wbp_needle_photo"].indexOf(k); return i < 0 ? 9 : i; };
    const photos = [...r.photos].sort((a, b) => order(a.keywords) - order(b.keywords));
    S.photoIdx = Math.min(S.photoIdx, photos.length - 1);
    const p = photos[S.photoIdx];
    const cap = (x) => (x.keywords ? photoName(x.keywords) : x.name || "Photo");
    const isImg = (x) => !x.contentType || /^image\//.test(x.contentType);
    el.innerHTML = `
      <figure class="m-main">${isImg(p)
        ? `<img src="${esc(attUrl(r.oid, p.id))}" alt="${esc(cap(p))}" data-full="${esc(attUrl(r.oid, p.id))}" title="Click to view full size"/>`
        : `<a href="${esc(attUrl(r.oid, p.id))}" target="_blank" rel="noopener">Open ${esc(p.name)}</a>`}
        <figcaption>${esc(cap(p))} <span>${S.photoIdx + 1} / ${photos.length}</span></figcaption></figure>
      ${photos.length > 1 ? `<div class="m-thumbs">${photos.map((x, i) => `<button type="button" class="m-thumb ${i === S.photoIdx ? "on" : ""}" data-photo="${i}" title="${esc(cap(x))}">
        ${isImg(x) ? `<img loading="lazy" src="${esc(attUrl(r.oid, x.id))}" alt="${esc(cap(x))}"/>` : `<span>${esc(cap(x))}</span>`}</button>`).join("")}</div>` : ""}`;
  }

  // Value shown when not editing: the form's answer wording, dates spelled out, lists as tags.
  function displayValue(f, v) {
    if (blank(v)) return null;
    if (f.name === "record_type") return esc(typeName(v));
    if (f.type === "esriFieldTypeDate") return esc(isDateTimeField(f) ? niceDateTime(v) : niceDate(v));
    if (C.multiSelect[f.name]) return `<span class="tags">${multi(v).map((c) => `<span class="tag">${esc(choiceName(f.name, c, pretty(c)))}</span>`).join("")}</span>`;
    if (f.domain && f.domain.codedValues) {
      const cv = f.domain.codedValues.find((c) => String(c.code) === String(v));
      return esc(choiceName(f.name, v, cv ? cv.name : v));
    }
    if (f.name === "elevation" || f.name === "horizontal_accuracy") { const n = numOrNull(v); return esc(n == null ? v : n.toFixed(1)); }
    if (f.name === "latitude" || f.name === "longitude") { const n = numOrNull(v); return esc(n == null ? v : n.toFixed(6)); }
    return esc(v);
  }
  function inputFor(r, f) {
    const val = current(r, f.name);
    const data = `data-field="${esc(f.name)}"`;
    if (LOCKED.has(f.name)) return `<div class="ro-val">${displayValue(f, val) ?? "—"}<small>Set from the point's location</small></div>`;
    if (C.multiSelect[f.name]) {
      const chosen = multi(val);
      const opts = [...C.multiSelect[f.name], ...chosen.filter((c) => !C.multiSelect[f.name].includes(c))];
      return `<div class="checks" ${data} data-multi="1">${opts
        .map((o) => `<label><input type="checkbox" value="${esc(o)}" ${chosen.includes(o) ? "checked" : ""}/><span>${esc(choiceName(f.name, o, pretty(o)))}</span></label>`).join("")}</div>`;
    }
    if (f.domain && f.domain.codedValues) {
      const codes = f.domain.codedValues.map((c) => String(c.code));
      const extra = !blank(val) && !codes.includes(String(val)) ? `<option value="${esc(val)}" selected>${esc(val)} (old answer)</option>` : "";
      return `<select ${data}><option value="">—</option>${f.domain.codedValues
        .map((c) => `<option value="${esc(c.code)}" ${String(c.code) === String(val ?? "") ? "selected" : ""}>${esc(f.name === "record_type" ? typeName(c.code) : choiceName(f.name, c.code, c.name))}</option>`)
        .join("")}${extra}</select>`;
    }
    if (f.type === "esriFieldTypeDate")
      return isDateTimeField(f)
        ? `<input type="datetime-local" ${data} data-kind="datetime" value="${esc(localDateTime(val))}"/>`
        : `<input type="date" ${data} data-kind="date" value="${esc(localDate(val))}"/>`;
    if (/Integer|Double|Single/.test(f.type))
      return `<input type="number" ${data} data-kind="${/Integer/.test(f.type) ? "int" : "num"}" value="${esc(val ?? "")}"/>`;
    if ((f.length || 0) > 255 || /notes|report|reason/.test(f.name)) return `<textarea ${data} rows="3">${esc(val ?? "")}</textarea>`;
    return `<input type="text" ${data} value="${esc(val ?? "")}"/>`;
  }
  // One question: label above its answer, so long answers wrap inside their own box.
  function fieldBlock(r, f, label, wide) {
    const question = fromForm(FL.fields[f.name]) || "";
    const changed = S.edits[r.oid] && f.name in S.edits[r.oid];
    const lab = `<span class="f-label"${question && question !== label ? ` title="${esc(question)}"` : ""}>${esc(label)}${changed ? ' <em>edited</em>' : ""}</span>`;
    const isWide = wide || C.multiSelect[f.name] || (f.length || 0) > 255;
    if (S.editMode && S.canEdit)
      return `<div class="fld edit ${isWide ? "wide" : ""} ${changed ? "changed" : ""}">${lab}${inputFor(r, f)}</div>`;
    const v = displayValue(f, current(r, f.name));
    return `<div class="fld ${isWide ? "wide" : ""} ${changed ? "changed" : ""}">${lab}<div class="f-val ${v == null ? "unanswered" : ""}">${v ?? "Not answered"}</div></div>`;
  }
  const fieldLabelFallback = (f) =>
    (I.has("field_" + f.name) ? t("field_" + f.name) : null) || fromForm(FL.fields[f.name]) || (f.alias || f.name).trim();

  // "3 not answered": click to show or hide the questions with no answer in that section.
  const blankToggle = (key, n) => {
    const on = S.showBlank.has(key);
    return `<button type="button" class="count blank-toggle" data-blank="${key}" aria-pressed="${on}" title="${on ? "Hide" : "Show"} the questions with no answer">${n} not answered <span>${on ? "Hide" : "Show"}</span></button>`;
  };
  function renderInfo(r) {
    const a = r.attr, c = counts(r);
    const editing = S.editMode && S.canEdit;
    const isTree = a.record_type === "Presence";
    let h = "";

    // 1. What needs attention.
    h += `<section class="m-card m-checks ${c.errors ? "has-err" : c.warns ? "has-warn" : "ok"}">
      <h3>${c.errors || c.warns ? `Needs a look <span class="count">${[c.errors && `${c.errors} error${c.errors > 1 ? "s" : ""}`, c.warns && `${c.warns} warning${c.warns > 1 ? "s" : ""}`].filter(Boolean).join(", ")}</span>` : "Automatic checks"}</h3>
      ${r.issues.length ? `<ul class="issues">${r.issues.map((i) => `<li class="${i.level}">${esc(i.text())}</li>`).join("")}</ul>` : `<p class="ok-line">No problems found.</p>`}</section>`;

    // 2. Review.
    if (S.qcOn) {
      const stKey = qcKey(current(r, C.qcField));
      const wp = String(a[C.wpefField] || "").trim() || "Not Checked";
      const wpLine = S.fieldsBy.has(C.wpefField) && C.wpefField !== C.qcField
        ? `<p class="wpef-line"><span class="pill ${wp === "Approved" ? "approved" : wp === "Not Approved" ? "needs_fix" : "unchecked"}">${esc(I.has("wpef_" + wp) ? t("wpef_" + wp) : wp)}</span>
            <span class="muted">${wp === "Approved" ? "In the Forest Service's verified data." : "Set by the WPEF partner, not here."}</span></p>` : "";
      const extras = QCX.filter((n) => S.fieldsBy.has(n));
      const last = a.EditDate ? `Last edited ${niceDate(a.EditDate)} by ${editorOf(a)}` : "";
      h += `<section class="m-card m-review"><h3>Review <span class="count">${esc(last)}</span></h3>
        ${S.canEdit ? `<div class="rv-buttons">
          <button type="button" class="rv approve ${stKey === "Approved" ? "on" : ""}" data-review="${esc(C.qcApprove)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>${esc(t("btn_approve"))}</button>
          <button type="button" class="rv reject ${stKey === "Not Approved" ? "on" : ""}" data-review="${esc(C.qcReject)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>${esc(t("btn_reject"))}</button>
          ${stKey ? `<button type="button" class="linkish" data-review="${esc(C.qcUnreviewed)}">Reset to not checked</button>` : ""}
        </div>` : `<p class="muted">Status: <b>${esc(stKey ? statusName(stKey) : "Not checked")}</b></p>`}
        ${wpLine}
        <div class="fgrid">${extras.map((n) => fieldBlock(r, S.fieldsBy.get(n), REVIEW_LABELS[n] || fieldLabelFallback(S.fieldsBy.get(n)), n === "data_flag_reason")).join("")}</div>
        ${S.canEdit && !editing ? `<p class="hint">${esc(t("review_hint"))}</p>` : ""}</section>`;
    }

    // 3. Edit switch for the answers (not on a review-only page).
    if (C.reviewOnly) {}
    else if (S.canEdit)
      h += `<div class="m-editbar">${editing
        ? `<span>Editing record #${r.oid}. Changes are highlighted; save at the bottom.</span><button type="button" class="secondary small" data-act="view">Done editing</button>`
        : `<button type="button" class="cta small" data-act="edit"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>Edit record</button>`}</div>`;
    else h += `<p class="readonly-note">${esc(t("edit_readonly_note"))}</p>`;

    // 4. The answers, grouped the way the form asks them.
    const used = new Set([...QCX, C.qcField, C.wpefField]);
    const emptySecs = [];
    for (const sec of SECTIONS) {
      const fs = sec.fields.filter(([n]) => S.fieldsBy.has(n));
      fs.forEach(([n]) => used.add(n));
      if (!fs.length) continue;
      const answered = fs.filter(([n]) => !blank(current(r, n)));
      // Absence records skip the tree questions unless something was filled in.
      if (sec.tree && !isTree && !answered.length && !editing) continue;
      const showAll = editing || S.showBlank.has(sec.key);
      if (!answered.length && !showAll && sec.key !== "place") { emptySecs.push(sec); continue; }
      const shown = showAll ? fs : answered;
      const blankN = fs.length - answered.length;
      const body = shown.length
        ? `<div class="fgrid">${shown.map(([n, label, wide]) => fieldBlock(r, S.fieldsBy.get(n), label, wide)).join("")}</div>`
        : `<p class="muted">No answers in this section.</p>`;
      const extra = sec.key === "place" ? locationLines(r) : "";
      h += `<details class="m-card m-sec" ${sec.collapsed && !editing ? "" : "open"} data-sec="${sec.key}">
        <summary><h3>${esc(sec.title)}</h3>${blankN && !editing ? blankToggle(sec.key, blankN) : ""}</summary>${body}${extra}</details>`;
    }
    // 5. Everything else on the layer (questions from earlier versions of the form).
    const rest = S.meta.fields.filter((f) => !used.has(f.name) && !SYSTEM.has(f.name) && f.type !== "esriFieldTypeOID" && f.type !== "esriFieldTypeGlobalID" && !C.hiddenFields.includes(f.name));
    const restShown = editing ? rest : rest.filter((f) => !blank(current(r, f.name)));
    if (restShown.length)
      h += `<details class="m-card m-sec" data-sec="older"><summary><h3>Older form questions</h3><span class="count">${restShown.length} with answers</span></summary>
        <div class="fgrid">${restShown.map((f) => fieldBlock(r, f, fieldLabelFallback(f))).join("")}</div></details>`;
    if (emptySecs.length)
      h += `<p class="m-empty-secs">No answers in: ${emptySecs.map((s) => `<button type="button" class="linkish" data-blank="${s.key}" title="Show this section's questions">${esc(s.title)}</button>`).join(", ")}${S.canEdit && !C.reviewOnly ? " (use Edit record to fill them in)" : ""}</p>`;

    // Keep sections the user opened or closed the same way when re-rendering.
    const openState = {};
    document.querySelectorAll("#m-info details[data-sec]").forEach((d) => (openState[d.dataset.sec] = d.open));
    const keepScroll = $("#m-info").scrollTop;
    $("#m-info").innerHTML = h;
    if (S.modalKeep === r.oid) {
      document.querySelectorAll("#m-info details[data-sec]").forEach((d) => { if (d.dataset.sec in openState) d.open = openState[d.dataset.sec]; });
      $("#m-info").scrollTop = keepScroll;
    }
    S.modalKeep = r.oid;
  }
  function locationLines(r) {
    const a = r.attr, mv = S.moves[r.oid];
    const by = (when, who) => `${esc(niceDateTime(when))} by ${esc(who || t("public_form"))}`;
    return `<dl class="meta-list">
      <div><dt>Point</dt><dd>${hasLocation(r) ? `${r.geom.y.toFixed(6)}, ${r.geom.x.toFixed(6)}` : "No location"}${mv ? `<br><b class="moved">Moving to ${mv.y.toFixed(6)}, ${mv.x.toFixed(6)} (unsaved)</b>` : ""}</dd></div>
      <div><dt>Submitted</dt><dd>${by(a.CreationDate, a.Creator)}</dd></div>
      <div><dt>Last edited</dt><dd>${by(a.EditDate, editorOf(a))}</dd></div></dl>`;
  }
  // ArcGIS leaves Editor blank both for public form submissions and for the hourly
  // field-data-sync job (it signs in as an app, not a person). A form submission is
  // edited when it's created; a blank-editor edit well after that is the job.
  function editorOf(a) {
    if (a.Editor) return a.Editor;
    return a.EditDate && a.CreationDate && a.EditDate - a.CreationDate > 10 * 60e3 ? t("sync_job") : t("public_form");
  }

  function renderMoveBar(r) {
    const el = $("#m-move");
    if (!S.canEdit || C.reviewOnly) { el.innerHTML = ""; return; }
    el.innerHTML = S.moving
      ? `<span class="hint">Click the map where this record should be.</span><button type="button" class="secondary small" data-act="move-cancel">Cancel</button>`
      : `<button type="button" class="secondary small" data-act="move">Move point</button>${S.moves[r.oid] ? `<button type="button" class="linkish" data-act="move-undo">Undo move</button>` : ""}`;
  }

  function renderFoot() {
    const el = $("#m-foot");
    const r = S.byOid.get(S.modal);
    if (!r) { el.hidden = true; return; }
    const dirty = recordDirty(r.oid);
    if (S.pendingNav && dirty) {
      el.hidden = false;
      el.className = "m-foot ask";
      el.innerHTML = `<span><b>You have unsaved changes to record #${r.oid}.</b></span>
        <button type="button" class="cta small" data-act="save-go">Save and continue</button>
        <button type="button" class="secondary small" data-act="discard-go">Discard changes</button>
        <button type="button" class="linkish" data-act="stay">Keep editing</button>`;
      return;
    }
    S.pendingNav = null;
    if (!dirty) { el.hidden = true; return; }
    const n = Object.keys(S.edits[r.oid] || {}).length + (S.moves[r.oid] ? 1 : 0);
    el.hidden = false;
    el.className = "m-foot";
    el.innerHTML = `<span>${n} unsaved change${n > 1 ? "s" : ""}</span>
      <button type="button" class="secondary small" data-act="discard">Discard</button>
      <button type="button" class="cta" data-act="save">Save changes</button>`;
  }

  // Small map in the popup: this record's point, and where it's being moved to.
  function updateModalMap(r, fresh) {
    if (!S.mView) {
      S.mGfx = new GraphicsLayer();
      S.mView = new MapView({ container: "m-map", map: new EsriMap({ basemap: "hybrid", layers: [S.mGfx] }), center: [-118, 46], zoom: 5, ui: { components: ["zoom", "attribution"] } });
      S.mView.on("click", (e) => {
        if (!S.moving || S.modal == null) return;
        S.moves[S.modal] = { x: e.mapPoint.longitude, y: e.mapPoint.latitude };
        S.moving = false;
        S.mView.container.style.cursor = "";
        toast(t("moved_toast"));
        renderModal();
      });
    }
    S.mGfx.removeAll();
    const mv = S.moves[r.oid];
    const sym = symbolFor(shape(r.attr.record_type), statusOf(r), true);
    if (hasLocation(r)) S.mGfx.add(new Graphic({ geometry: { type: "point", x: r.geom.x, y: r.geom.y, spatialReference: { wkid: 4326 } }, symbol: mv ? { ...sym, width: "16px", height: "18px" } : sym }));
    if (mv) {
      if (hasLocation(r)) S.mGfx.add(new Graphic({ geometry: { type: "polyline", paths: [[[r.geom.x, r.geom.y], [mv.x, mv.y]]], spatialReference: { wkid: 4326 } }, symbol: { type: "simple-line", color: "#e14a00", width: 2, style: "dash" } }));
      S.mGfx.add(new Graphic({ geometry: { type: "point", x: mv.x, y: mv.y, spatialReference: { wkid: 4326 } }, symbol: { type: "simple-marker", style: "circle", size: 14, color: [225, 74, 0, 0.35], outline: { color: "#e14a00", width: 2.5 } } }));
    }
    S.mView.container.style.cursor = S.moving ? "crosshair" : "";
    if (fresh && hasLocation(r)) S.mView.when(() => S.mView.goTo({ center: [r.geom.x, r.geom.y], zoom: 14 }, { animate: false }).catch(() => {}));
  }

  // ---------- popup events ----------
  $("#modal").addEventListener("click", async (e) => {
    const img = e.target.closest("img[data-full]");
    if (img) return lightbox(img.dataset.full, img.alt);
    const ph = e.target.closest("[data-photo]");
    if (ph) { S.photoIdx = Number(ph.dataset.photo); renderPhotos(S.byOid.get(S.modal)); return; }
    const rv = e.target.closest("[data-review]");
    if (rv) {
      const q = rv.dataset.review;
      if (q === C.qcUnreviewed && !confirm(t("confirm_reset"))) return;
      setEdit(S.modal, C.qcField, q);
      await save();
      return;
    }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const a = act.dataset.act;
    if (a === "close") return closeRecord();
    if (a === "prev") return step(-1);
    if (a === "next") return step(1);
    if (a === "edit") { S.editMode = true; renderInfo(S.byOid.get(S.modal)); return; }
    if (a === "view") { S.editMode = false; renderInfo(S.byOid.get(S.modal)); return; }
    if (a === "move") { S.moving = true; renderModal(); return; }
    if (a === "move-cancel") { S.moving = false; renderModal(); return; }
    if (a === "move-undo") { delete S.moves[S.modal]; renderModal(); return; }
    if (a === "discard") { delete S.edits[S.modal]; delete S.moves[S.modal]; renderModal(); render(); return; }
    if (a === "save") { await save(); return; }
    if (a === "stay") { S.pendingNav = null; renderFoot(); return; }
    if (a === "discard-go" || a === "save-go") {
      const go = S.pendingNav;
      if (a === "save-go") { const ok = await save(); if (!ok) return; }
      else { delete S.edits[S.modal]; delete S.moves[S.modal]; }
      S.pendingNav = null;
      if (go) go();
    }
  });
  $("#m-info").addEventListener("click", (e) => {
    const b = e.target.closest("[data-blank]");
    if (!b) return;
    e.preventDefault(); // the toggle sits in the section header; don't open or close the section
    const key = b.dataset.blank;
    if (S.showBlank.has(key)) S.showBlank.delete(key);
    else S.showBlank.add(key);
    S.modalKeep = S.modal;
    renderInfo(S.byOid.get(S.modal));
    const d = document.querySelector(`#m-info details[data-sec="${key}"]`);
    if (d && S.showBlank.has(key)) { d.open = true; if (!b.isConnected) d.scrollIntoView({ block: "nearest" }); }
  });
  $("#m-info").addEventListener("change", (e) => {
    const el = e.target;
    const host = el.closest("[data-field]");
    if (!host || S.modal == null) return;
    const field = host.dataset.field, oid = S.modal;
    let v;
    if (host.dataset.multi) {
      v = [...host.querySelectorAll("input:checked")].map((x) => x.value).join(",") || null;
    } else if (el.dataset.kind === "datetime") {
      v = localToUtc(el.value);
    } else if (el.dataset.kind === "date") {
      if (!el.value) v = null;
      else {
        const old = S.byOid.get(oid).attr[field];
        const newMid = localToUtc(el.value + "T00:00");
        v = old == null ? newMid : newMid + (old - localToUtc(localDate(old) + "T00:00"));
      }
    } else if (el.dataset.kind === "int" || el.dataset.kind === "num") {
      v = el.value === "" ? null : Number(el.value);
      if (el.dataset.kind === "int" && v != null) v = Math.round(v);
    } else {
      v = el.value; // Survey123 stores blank text answers as ""
    }
    setEdit(oid, field, v);
    // Mark just this field instead of redrawing, so focus and typing aren't interrupted.
    const box = host.closest(".fld");
    const isChanged = !!(S.edits[oid] && field in S.edits[oid]);
    box.classList.toggle("changed", isChanged);
    const lab = box.querySelector(".f-label");
    const em = lab.querySelector("em");
    if (isChanged && !em) lab.insertAdjacentHTML("beforeend", " <em>edited</em>");
    if (!isChanged && em) em.remove();
    renderFoot();
  });
  document.addEventListener("keydown", (e) => {
    if (S.modal == null) return;
    if (document.querySelector(".lightbox")) { if (e.key === "Escape") document.querySelector(".lightbox").remove(); return; }
    const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement && document.activeElement.tagName);
    if (e.key === "Escape") { if (S.moving) { S.moving = false; renderModal(); } else if (typing) document.activeElement.blur(); else closeRecord(); return; }
    if (typing) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
    if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
  });

  function setEdit(oid, field, value) {
    const O = Number(oid);
    const orig = S.byOid.get(O).attr;
    const same = (orig[field] ?? null) === (value ?? null) || (blank(orig[field]) && blank(value));
    S.edits[O] = S.edits[O] || {};
    if (same) delete S.edits[O][field]; else S.edits[O][field] = value;
    if (!Object.keys(S.edits[O]).length) delete S.edits[O];
  }

  // Saves every record with unsaved changes (in practice the open one: leaving a record asks first).
  async function save() {
    if (!dirtyCount() || !S.canEdit) return false;
    const oids = [...new Set([...Object.keys(S.edits), ...Object.keys(S.moves)])].map(Number);
    const updates = oids.map((oid) => {
      const u = { attributes: { [S.meta.objectIdField]: oid, ...(S.edits[oid] || {}) } };
      const m = S.moves[oid];
      if (m) {
        u.geometry = { x: m.x, y: m.y, spatialReference: { wkid: 4326 } };
        // Keep the form's text copies of the coordinates in step with the point.
        if (S.fieldsBy.has("latitude")) u.attributes.latitude = m.y.toFixed(8);
        if (S.fieldsBy.has("longitude")) u.attributes.longitude = m.x.toFixed(8);
      }
      return u;
    });
    $("#m-foot").querySelectorAll("button").forEach((b) => (b.disabled = true));
    let ok = false;
    try {
      const r = await esriRequest(`${C.serviceUrl}/applyEdits`, {
        method: "post", responseType: "json",
        query: { f: "json", edits: JSON.stringify([{ id: L, updates }]), rollbackOnFailure: true },
      });
      if (r.data.error) throw new Error(r.data.error.message);
      const failed = (r.data || []).flatMap((l) => (l.updateResults || []).filter((u) => !u.success).map((u) => u.error && u.error.description));
      if (failed.length) throw new Error(failed.join("; ") || "Some updates failed");
      for (const u of updates) {
        const rec = S.byOid.get(u.attributes[S.meta.objectIdField]);
        Object.assign(rec.attr, u.attributes);
        if (u.geometry) rec.geom = { x: u.geometry.x, y: u.geometry.y };
        rec.attr.EditDate = Date.now();
        if (S.user) rec.attr.Editor = S.user.username;
        derive(rec);
      }
      S.edits = {};
      S.moves = {};
      computeAllIssues();
      toast(t("saved_n", { n: oids.length }));
      ok = true;
    } catch (err) {
      toast(t("save_failed", { error: err.message }), true);
    }
    render();
    renderModal();
    return ok;
  }

  // ---------- misc UI ----------
  function lightbox(src, cap) {
    const d = document.createElement("div");
    d.className = "lightbox";
    d.innerHTML = `<img src="${esc(src)}" alt=""/><div>${esc(cap)}</div>`;
    d.addEventListener("click", () => d.remove());
    document.body.appendChild(d);
  }
  let toastTimer;
  function toast(msg, isErr) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = "toast" + (isErr ? " error" : "");
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), isErr ? 8000 : 3000);
  }
  window.addEventListener("beforeunload", (e) => {
    if (dirtyCount()) { e.preventDefault(); e.returnValue = ""; }
  });

  // ---------- light / dark mode ----------
  // index.html applies the saved choice before the page draws; this keeps the
  // switch, the ArcGIS widget styles, the basemap, map icons and charts in step.
  const themedBasemap = () => (isDark() ? "dark-gray-vector" : "topo-vector");
  function renderThemeSwitch() {
    document.querySelectorAll("[data-theme-set]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.themeSet === (isDark() ? "dark" : "light"))));
  }
  // The map popup is a Calcite component; its light / dark colours follow these body
  // classes, not the ArcGIS theme stylesheet.
  // The map's UI layer (where the popup lives) sets its own mode when the map starts,
  // so switch it too.
  function syncCalciteMode() {
    for (const el of [document.body, ...document.querySelectorAll(".esri-ui")]) {
      el.classList.toggle("calcite-mode-dark", isDark());
      el.classList.toggle("calcite-mode-light", !isDark());
    }
  }
  syncCalciteMode();
  function setTheme(theme) {
    if ((theme === "dark") === isDark()) return;
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("wbp-qc-theme", theme); } catch (e) { /* private mode: lasts this visit */ }
    const link = document.getElementById("esri-theme");
    if (link) link.href = `https://js.arcgis.com/4.34/esri/themes/${theme}/main.css`;
    syncCalciteMode();
    STATUS_COL = STATUS_COL_FOR();
    renderThemeSwitch();
    if (S.view) {
      // Switch the terrain basemap; the imagery toggle starts again from it.
      S.view.map.basemap = themedBasemap();
      restyleBoundaries();
      S.view.ui.remove(S.toggle);
      S.toggle.destroy();
      S.toggle = new BasemapToggle({ view: S.view, nextBasemap: "hybrid" });
      S.view.ui.add(S.toggle, "bottom-right");
      renderLegend();
      syncCalciteMode();
    }
    render();
    if (S.modal != null) renderModal();
  }
  $("#theme-switch").addEventListener("click", (e) => {
    const b = e.target.closest("[data-theme-set]");
    if (b) setTheme(b.dataset.themeSet);
  });
  renderThemeSwitch();

  // Exposed for debugging in the browser console only.
  window.qcApp = { S, esriId, start, computeAllIssues, openRecord };
  init();
});
