// Tracking Whitebark Pine QC dashboard settings. Nothing in this file is secret:
// the OAuth client ID is public by design (sign-in uses PKCE, no client secret).
window.QC_CONFIG = {
  // Organization portal people sign in to.
  portalUrl: "https://advsci.maps.arcgis.com",

  // Client ID of the OAuth 2.0 credentials item registered in ArcGIS Online
  // (Content → New item → Developer credentials → OAuth 2.0 credentials).
  // Its redirect URLs must include every address the app is served from. See README step 1.
  appId: "aDfTY5J7LzSK2Njc",

  // Feature service the app reads and edits: the QC hosted view of the Survey123 layer
  // (Query + Update, geometry updates allowed, shared only with the "Whitebark Pine QC"
  // group). See README "Setup".
  serviceUrl: "https://services5.arcgis.com/jnYf2Emqbv8T64a0/arcgis/rest/services/Tracking_Whitebark_Pine_QC_view/FeatureServer",
  surveyLayerId: 0,

  // Times are stored in UTC. Seasons are split on Pacific dates (Ricky's 2026-27 rule),
  // so dates are shown and edited in Pacific time, including Montana records.
  timeZone: "America/Los_Angeles",
  timeZoneLabel: "Pacific",

  // Seasons by record date (Pacific). The Season filter starts on defaultSeason
  // ("" = all seasons, Ricky 2026-12-18).
  seasons: [
    { key: "2025-26", label: "2025–26 (OR/WA)", to: "2026-12-01" },
    { key: "2026-27", label: "2026–27 (R1 + R6)", from: "2026-12-02" },
  ],
  defaultSeason: "",

  // Region from the record's national forest when it's filled in, otherwise from its
  // location. Region 1 = Idaho panhandle + Montana; Region 6 = Oregon + Washington.
  region1Forests: [
    "Idaho Panhandle", "Nez Perce-Clearwater", "Kootenai", "Flathead", "Lolo", "Bitterroot",
    "Beaverhead-Deerlodge", "Helena-Lewis and Clark", "Custer Gallatin",
  ],
  // Location fallback: east of the Washington–Idaho line (north of 46°N) or east of
  // Hells Canyon. Approximate along the Snake River; the forest name wins when present.
  region1Test: (x, y) => x > -116.45 || (x > -117.04 && y > 46),

  // Survey123 select_multiple questions (the form's current choices; older answers
  // such as "yes"/"no" still show as extra checkboxes).
  multiSelect: {
    confidence_reasons: [
      "five_needles_in_bundle", "needles_3.5_inches_or_less", "smooth_needle_margins",
      "tree_lacks_distinct_branch_whorls", "branches_are_upswept_crown_broad_and_flat",
      "egg_shaped_seed_cones_present", "other",
    ],
    blister_rust: [
      "swollen_zone", "rodent_mammal_chewing", "roughened_bark", "old_cankers",
      "sporulating_cankers", "no_evidence_of_blister_rust", "unable_to_assess",
    ],
    mountain_pine_beetle: [
      "pin_holes_in_tree_trunk", "pitch_tubes", "frass", "galleries_under_bark", "no_evidence", "unable_to_assess",
    ],
    cone_conelet_presence: ["Cones", "Conelets", "I_dont_see_any", "Unable_to_assess"],
  },

  // Editing switch. Editing is on when the QC view allows updates; the switch in the top
  // bar turns the view's "Update" capability on or off for everyone. Only these
  // usernames see the switch (changing the view also needs an org admin or its owner).
  editAdmins: ["rjones_advsci"],

  // Two review steps, two fields:
  // 1. Lila's check is Data Check Status (data_check_status). The Approve / Flag buttons
  //    set it. "Checked" records (and any marked "Very confident") appear in the
  //    "Whitebark Pine Observations to Verify" view that our WPEF partner checks.
  // 2. WPEF's check is WPEF Data Check Status (wpef_data_check), set by the partner.
  //    "Approved" records appear in "Verified Whitebark Pine Data", which feeds the
  //    Forest Service dashboard. This page only shows and filters it, never changes it.
  // "Not_checked" and blank both count as not reviewed.
  qcField: "data_check_status",
  qcApprove: "Checked",
  qcReject: "Flag",
  qcUnreviewed: "Not_checked",
  wpefField: "wpef_data_check",
  // Other review questions on the layer, shown with the review buttons.
  qcExtraFields: ["id_verified_by", "data_flag_reason"],

  // The map opens on this box (WGS84 degrees: Oregon, Washington, Idaho panhandle, Montana).
  projectArea: { xmin: -124.8, ymin: 41.8, xmax: -104.0, ymax: 49.1 },

  // Automatic check thresholds.
  checks: {
    earliestDate: "2025-09-01", // project start
    maxAccuracyM: 20, // phone GPS horizontal accuracy, metres
    minElevationM: 1200, // whitebark is rare below ~4,000 ft
    maxElevationM: 3700,
    duplicateM: 15, // same volunteer, same day, closer than this = possible duplicate
  },

  // Photos a Presence record should have (attachment keywords = Survey123 question names).
  presencePhotos: ["tree_photo", "fascicle_photo"],

  // Fields never shown in the edit form (system fields and calculated GPS details shown elsewhere).
  hiddenFields: [],
  // Fields shown read-only (calculated by Survey123 from the location).
  readOnlyFields: ["horizontal_accuracy", "elevation", "wpef_data_check"],

  // Boundaries drawn on the map. Forests: the parts above 5,000 ft of every national
  // forest in Forest Service Regions 1 (Montana / north Idaho) and 6 (Oregon /
  // Washington), plus Klamath, which has records. Built by tools/build_forest_5000ft.R
  // into data/forests-5000ft.geojson; rerun it if records turn up in another forest.
  // Wildernesses: those holding records in the current filter. The names match
  // national_forest and wilderness_area (filled hourly by field-data-sync from these
  // same sources). Clicking one shows its presence / absence counts.
  boundaries: {
    forest: { url: "data/forests-5000ft.geojson", geojson: true, nameField: "forestname", extraFields: ["pct_of_forest"],
      always: "region IN ('01','06')", regionField: "region", regions: { r1: "01", r6: "06" } },
    wilderness: { url: "https://services1.arcgis.com/ERdCHt0sNM6dENSD/arcgis/rest/services/Wilderness_Areas_in_the_United_States/FeatureServer/0", nameField: "NAME" },
  },
};

// The WPEF partner page (/wpef/, Julee at the Whitebark Pine Ecosystem Foundation).
// Same dashboard on the "Whitebark Pine Observations to Verify" view (records with
// id_confidence = Very confident or Data Check Status = Checked; shared with the
// WPEF / AS groups). That view lets only wpef_data_check be edited and hides volunteer
// names and AS review fields. Approved records go to the Forest Service's
// "Verified Whitebark Pine Data" view.
if (window.QC_SITE === "wpef") Object.assign(window.QC_CONFIG, {
  // Any ArcGIS Online account (Julee's is in the WPEF organization, not ours).
  portalUrl: "https://www.arcgis.com",
  serviceUrl: "https://services5.arcgis.com/jnYf2Emqbv8T64a0/arcgis/rest/services/Whitebark_Pine_Observations_to_Verify/FeatureServer",
  qcField: "wpef_data_check", qcApprove: "Approved", qcReject: "Not Approved", qcUnreviewed: "Not Checked",
  qcExtraFields: [],
  reviewOnly: true, // only the WPEF check can be changed here
  simpleLegend: true, // one column: Whitebark Pine, National forests, Wilderness areas; no headers or On / Off switch
  presenceOnly: true, // the view holds Presence records only: no Record type filter or Absence legend
  editAdmins: [],
  readOnlyFields: ["horizontal_accuracy", "elevation"],
  strings: {
    title: "Whitebark Pine Data Verification (WPEF)",
    brand_sub: "WPEF VERIFICATION", signin_h: "SIGN IN TO VERIFY WHITEBARK PINE DATA",
    signin_p: "Use the ArcGIS account that has access to the “Whitebark Pine Observations to Verify” layer.",
    signin_no_data: "Signed in as {user}, but the data couldn't be read:\n{error}\n\nYour account may not be in the WPEF / AS sharing group. Contact Ricky Jones at Adventure Scientists.",
    f_review: "WPEF check (WPEF Data Check Status)", opt_flagged: "Not approved", chip_review: "WPEF check",
    btn_approve: "Approve", btn_reject: "Not approved", lg_presence: "Whitebark Pine",
    ch_weekly_sub: "Records by week of the record date.",
    ch_health_sub: "Share of trees assessed for each question.",
    "status_Not Approved": "Not approved", flag_not_approved: "Not approved",
    review_hint: "Approve sets WPEF Data Check Status to Approved, which adds the record to the Forest Service's “Verified Whitebark Pine Data”. Not approved keeps it out.",
    confirm_reset: "Set WPEF Data Check Status back to Not Checked?",
  },
});
