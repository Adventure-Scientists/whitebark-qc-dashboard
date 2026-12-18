# Tracking Whitebark Pine data quality dashboard

A static web app for reviewing and correcting Tracking Whitebark Pine Survey123
records, built for Lila (project manager) from the M-PROVE QC dashboard in
`mangroves/qc-dashboard`. People sign in with their Adventure Scientists ArcGIS
account. Every read and edit runs as that person, so ArcGIS Online sharing decides
who sees and edits what.

The same code also runs **Julee's WPEF verification page** at `/wpef/` (see
"WPEF partner page" below).

What it does:

- Three views across the top: **Map**, **Table** and **Charts** (link straight to
  one with `#map`, `#table` or `#charts`). Each fills the page.
- **Filters** button (top left) opens a side panel: search (record #, volunteer
  name or ID, trail, notes, ranger district), season (all seasons to start), region
  (R1 ID/MT, R6 OR/WA), national forest (including "no forest assigned"), land
  (in a national forest / in a wilderness area / in neither; a wilderness inside a
  forest counts as both), record type, cones or conelets (cones / conelets / at
  least one / both / none seen / unable to assess; a record with both counts under
  each), tree health (blister rust signs / mountain pine beetle signs / dieback),
  date range, your check (Data Check Status), WPEF check (WPEF Data Check Status)
  and automatic-check status. Filters apply as they
  change; **Done** or the arrow collapses the panel. Active filters show as chips
  next to the button, each with a × to remove it.
- **Tree health counts** under the toolbar, for the Presence records (trees) in the
  current filter: blister rust, mountain pine beetle, dieback, cones, conelets, each
  with its share of trees. "Signs" means the volunteer said yes or ticked a sign;
  dieback is any answer other than "Live, healthy tree, no flagged branches"; a
  tree with cones and conelets counts in both. Click one to show only those trees
  (click again to stop).
- **Light / Dark** switch in the top bar. Both use the brand's land palette (pine
  green surfaces, sage green marks, ranger orange buttons, black or white text, no
  blues). The choice is saved in that browser; a first visit follows the computer's
  own light/dark setting. Dark mode also switches the map to a dark basemap.
- **Map**: every filtered record as a small circle: Presence sage green, Absence
  faint white (kept in the background). Errors and
  warnings aren't drawn on the map (use the Automatic checks filter); the open
  record is larger with an orange ring. A legend sits bottom-left. The boundary
  popup follows the light / dark switch.
  **Boundaries**: national forests (thin sage outline) **trimmed to above 5,000 ft**,
  the elevation band this project surveys, and wilderness areas (light hatching,
  national wilderness layer). Forests: every national forest in Regions 1 and 6
  (Montana / north Idaho, Oregon / Washington) plus Klamath, records or not; picking
  a forest in the filter shows just that one, and picking a region shows that
  region's. Wildernesses: those holding records in the current filter. **Click a
  boundary** for its name, how much of the forest is above 5,000 ft, and its
  presence / absence counts (in the current filter, and in all records when a
  filter is on), with "Show only these records". Overlapping boundaries (a
  wilderness inside a forest) are listed together. Counts come from the records'
  `national_forest` / `wilderness_area`, so they include records below 5,000 ft.
  The legend's **On / Off** switch hides the boundaries so clicks only open records
  (remembered in that browser); its checkboxes hide forests or wildernesses alone.
- **Trimmed forests** live in `data/forests-5000ft.geojson` (3.9 MB), built by
  `tools/build_forest_5000ft.R` (R with sf and terra) from the Forest Service EDW
  forest boundaries and USGS 3DEP elevation at 120 m: keep ground at or above
  1,524 m, smooth the edge (close by 120 m), drop pieces under 2 km² (about 500
  acres), fill holes under 1 km², simplify to 60 m. Rerun with
  `Rscript qc-dashboard/tools/build_forest_5000ft.R <cache folder>` (about 10
  minutes the first time; the elevation is cached). Checked 2026-12-17: 651 of the
  661 presence records inside a forest fall inside the trimmed areas; the other 10
  sit within a few metres of 5,000 ft or on high ground smaller than 2 km².
  Hover for record
  #, date and volunteer; click to open. Basemap toggles between topo and imagery.
- **Table**: sortable list of the filtered records, plus the two CSV downloads.
- Automatic checks on each record: missing, future or after-submission dates; dates
  before the project start; no location or outside the project area; missing record
  type or volunteer ID (the Salesforce sync needs it); GPS accuracy over 20 m;
  elevation under 1,200 m or over 3,700 m; Presence records with no tree or needle
  photo; "not confident" IDs; cones/conelets marked with no count, or alongside
  "I don't see any"; blister rust or beetle signs alongside "no evidence"; snow
  with no depth; Absence records with tree details; possible duplicates (same
  volunteer, same day, Presence points within 15 m); and a volunteer ID still
  without a name two hours after submission (the ID isn't on any Salesforce
  Contact, see below). Thresholds are in `config.js`.
- **Record popup** (click a point or a row): fills most of the screen over a dimmed
  background. Left: photos (tree and needles first; thumbnails switch, click the big
  one for full size) and a small satellite map. Right, top to bottom: automatic
  checks, review, then the answers grouped as the form asks them (Observation,
  Volunteer & trip, The tree, Tree health, Cones & regeneration, Notes, Location,
  iNaturalist & cleaned values, Older form questions). Labels are short; hover one
  for the form's full question. Unanswered questions are hidden when viewing; click
  a section's "3 not answered · Show" to list them (Hide puts them away), or a
  section name in "No answers in: …". The choice stays while moving between
  records. Absence records skip the tree sections.
  ‹ › arrows (or the ← → keys) go to the previous / next record in the current
  filter and table order; Esc closes.
- **Review** has two steps on two fields:
  1. **Lila's check, Data Check Status** (`data_check_status`). Approve sets it to
     Checked, Flag to Flag, reset to Not checked; each saves straight away. Checked
     records (and any the volunteer marked "Very confident") appear in the
     "Whitebark Pine Observations to Verify" view that the WPEF partner reviews.
  2. **WPEF's check, WPEF Data Check Status** (`wpef_data_check`), set by the
     partner. Approved records appear in "Verified Whitebark Pine Data", which feeds
     the Forest Service dashboard. Shown and filterable here, never editable.
  Until 2026-12-17 the buttons wrongly wrote `wpef_data_check`; one record (#1104)
  was approved that way. `id_verified_by` and `data_flag_reason` ("Review notes")
  sit in the same card. Who changed a record last comes from ArcGIS's Editor / EditDate.
- **Edit record** switches the answers to form inputs (every field, including the
  multi-select questions). Changed fields are marked; Save / Discard appear at the
  bottom. Leaving a record with unsaved changes asks: save and continue, discard, or
  keep editing.
- **Move point** (under the small map): click it, then click the map. The new spot
  shows with a dashed line from the old one; Save writes the point and the form's
  `latitude` / `longitude` text fields.
- Downloads: the issue list, or every filtered record with season, region and check
  counts (CSV).
- An **editing switch** in the top bar, same as M-PROVE: only usernames in
  `editAdmins` see the button; it sets the QC view's capabilities to
  `Query,Update,Editing` or `Query`, so ArcGIS itself refuses edits when it's off.
- **Charts**, drawn from the filtered records: tiles (records, presence, absence, volunteers, review progress, share of
  trees with blister rust signs), records per week, records and review progress by
  national forest, tree health (blister rust, beetle, % dead, cones) for Presence
  records, and records per volunteer. Each chart has a table view.

It never deletes records. Edits go through `applyEdits` as updates only.

Data source: the Tracking Whitebark Pine Survey123 feature service
(`service_9868d8b0e55d441880d2d48034b522d7`, layer 0). The form is in Survey123
Connect at `~/ArcGIS/My Survey Designs/9ca8c0b478ed45cfa5416682c409044b`.

Seasons follow Ricky's 2026-12-02 rule: records dated on or after 2026-12-02
(Pacific) are 2026–27, everything earlier is 2025–26. Times are shown and edited
in Pacific time for every region.

## Setup

Done 2026-12-16 (checked with a signed-in test on localhost the same day):

- **Sign-in:** OAuth 2.0 credentials item "Whitebark Pine QC Dashboard Sign-In",
  client ID in `appId` (public, safe to commit; no secret is used). Redirect URLs:
  `http://localhost:8766` and `https://adventure-scientists.github.io/whitebark-qc-dashboard/`.
  Any new address the app is served from must be added there.
- **QC view:** "Tracking Whitebark Pine QC view" (item `949386c0c97845699661789cac467036`,
  owned by rjones_advsci), a view of the Survey123 layer with all fields. Capabilities
  `Query,Update,Editing`: no add, no delete. Geometry updates allowed (Move point needs
  it). Editor tracking on (Editor / EditDate show who changed a record last).
  `serviceUrl` in `config.js` points at it.
- **Group:** "Whitebark Pine QC" (`f847d02168454062825328c589aa5612`), private,
  invitation only. Owner rjones_advsci; member lila_advsci. Only the view is shared
  with it. To give someone else access, add them to the group. Only an item's owner can
  share it to a group.

The source service stays private (public capabilities `Create, Editing` for the
Survey123 form; only the owner and org admins can read it). Don't open it up.

Edits made through the view write to the same data the Survey123 form, Endurance's
records sync and the R scripts read. The public view
(`Public_Whitebark_Pine_Data_View`) and Endurance's map pick changes up on their next read.

## WPEF partner page (`/wpef/`)

**https://adventure-scientists.github.io/whitebark-qc-dashboard/wpef/**, for Julee at
the Whitebark Pine Ecosystem Foundation, who does the second check
(`wpef_data_check`) after Lila's Data Check Status.

- `wpef/index.html` is an exact copy of `index.html`. A script at the top of the page
  sees the `/wpef/` address, sets `window.QC_SITE = "wpef"` and adds
  `<base href="../">`, so the page loads the same files from the folder above. The
  `if (window.QC_SITE === "wpef")` block at the end of `config.js` switches it to the
  "Whitebark Pine Observations to Verify" view, sign-in through www.arcgis.com (any
  organization's account), `wpef_data_check` as the review field (Approve / Not
  approved / Reset), no answer editing or point moving, no Record type filter,
  presence / absence split or volunteer chart, a one-column map legend (Whitebark Pine, National
  forests, Wilderness areas; checkboxes for the two boundaries, no headers or On / Off
  switch: `simpleLegend`) (`presenceOnly`; the view holds Presence records), and its own
  wording (`strings`).
- The view (`d0fa4a48…`, filter: id_confidence = Very confident OR
  data_check_status = Checked) is shared with the WPEF / AS Collaboration and Sharing
  groups. It allows Update with only `wpef_data_check` editable and geometry
  updates off (set 2026-12-18), and hides volunteer names and AS review fields;
  `wilderness_area` is visible. Approved records reach the Forest Service's
  "Verified Whitebark Pine Data" view.
- When changing which fields a view shows or can edit through `updateDefinition`,
  send `visible: false` for every hidden field in the same call: a field listed
  without it becomes visible.

## Hosting

Hosted on GitHub Pages: **https://adventure-scientists.github.io/whitebark-qc-dashboard/**

The source lives in this folder of the `tracking-whitebark-pine` project. The public
repo [Adventure-Scientists/whitebark-qc-dashboard](https://github.com/Adventure-Scientists/whitebark-qc-dashboard)
holds only this folder's files, and Pages serves its `main` branch. To publish
changes, bump the `?v=` numbers in `index.html`, copy it to `wpef/index.html` (the
two must match), commit here, then from the `tracking-whitebark-pine` folder run:

```bash
git subtree push --prefix qc-dashboard https://github.com/Adventure-Scientists/whitebark-qc-dashboard.git main
```

The repo is public because the org is on GitHub's free plan, which only serves Pages
from public repos. Nothing in these files is secret: the data still needs a sign-in
from an account in the Whitebark Pine QC group.

## Run locally

```bash
cd qc-dashboard && python3 -m http.server 8766 --bind 127.0.0.1
```

Then open http://localhost:8766 (it must be a registered redirect URL; use
`localhost`, not `127.0.0.1`).

For a read-only look without sign-in, copy the folder somewhere, point `serviceUrl`
at `.../Public_Whitebark_Pine_Data_View/FeatureServer` and add
`anonymousPreview: true` to `config.js`. The public view has no volunteer names or
IDs, so volunteer columns and the duplicate check come up empty. Don't commit that
setting.

## Things to know

- **Filled automatically every hour** by the field-data-sync job
  (`~/Documents/AdventureScientists/field-data-sync`, `fill.py`), on blank fields
  only: `volunteer_name` (Salesforce Contact by volunteer ID), `national_forest`,
  `ranger_district` (Forest Service boundaries) and `wilderness_area` (National
  Wilderness Preservation System, added to the layer 2026-12-17). It never
  overwrites a value, so after moving a point into another forest, clear the forest
  and district here and the next run fills them for the new spot. `seed_zone`,
  `conservation_area` and `management_unit` came from the old WPEF join and are
  not filled. Survey123 calculations don't re-run when records are edited here;
  `horizontal_accuracy` and `elevation` are read-only.
- Changing `volunteer_id` changes which volunteer the record counts for in the
  Salesforce sync (`field-data-sync`) and Endurance.
- Region uses the national forest when it's filled in; otherwise the location
  (east of the WA–ID line north of 46°N, or east of Hells Canyon). Records near the
  Snake River without a forest may land in the wrong region.
- If the survey is republished with renamed questions, the edit form follows the
  new fields automatically, but the checks in `app.js` (`issuesFor`) and the charts
  refer to field names like `cone_conelet_presence` and may need updating.
- After changing question wording in Survey123 Connect, regenerate the labels:
  `python3 tools/build_form_labels.py "$HOME/ArcGIS/My Survey Designs/9ca8c0b478ed45cfa5416682c409044b/Tracking Whitebark Pine.xml"`.
- Long-term, field data stats are meant to live in Endurance/Houston. This dashboard
  edits Survey123 directly, so it stays useful as the place records get corrected.
- When publishing changes, bump the `?v=` number on the script and style links in
  `index.html` so browsers pick up the new files instead of cached ones.
