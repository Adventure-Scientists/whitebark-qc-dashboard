# Build data/forests-5000ft.geojson: the parts of each national forest above
# 5,000 ft (1,524 m), the elevation band this project surveys. The QC dashboard
# draws these on its map instead of the full forest boundaries.
#
#   Rscript qc-dashboard/tools/build_forest_5000ft.R <dem-cache-folder>
#
# Forests: every national forest in Forest Service Regions 1 and 6, plus the
# extra forests below that hold records (run again if records turn up elsewhere).
# Sources: forest boundaries from the Forest Service EDW service; elevation from
# USGS 3DEP (elevation.nationalmap.gov), fetched at RES metres per forest and kept
# in the cache folder so a rerun doesn't download again.
#
# Clean-up, chosen for a regional map that shows where whitebark can be:
#  - smooth the raster edge by closing (buffer out then in by SMOOTH m), which also
#    joins high ground split by a narrow notch;
#  - drop pieces smaller than MIN_PART (2 km², about 500 acres: single ridgetops
#    and knobs that would show as specks);
#  - fill holes smaller than MIN_HOLE (1 km²: small valleys and basins inside
#    high country);
#  - simplify to SIMPLIFY m and clip back to the forest boundary.

suppressPackageStartupMessages({ library(sf); library(terra) })
sf_use_s2(FALSE)

args <- commandArgs(trailingOnly = TRUE)
if (length(args) < 1) stop("Usage: Rscript build_forest_5000ft.R <dem-cache-folder>")
cache <- args[1]
dir.create(cache, showWarnings = FALSE, recursive = TRUE)
here <- dirname(normalizePath(sub("^--file=", "", grep("^--file=", commandArgs(FALSE), value = TRUE))))
out <- file.path(dirname(here), "data", "forests-5000ft.geojson")
dir.create(dirname(out), showWarnings = FALSE)

FT5000 <- 1524      # metres
RES <- 120          # DEM cell size, metres
SMOOTH <- 120       # closing distance, metres
MIN_PART <- 2e6     # m²
MIN_HOLE <- 1e6     # m²
SIMPLIFY <- 60      # metres
EXTRA <- c("Klamath National Forest")

EDW <- "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_ForestSystemBoundaries_01/MapServer/0/query"
DEM <- "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"
enc <- function(x) utils::URLencode(x, reserved = TRUE)

where <- sprintf("(region IN ('01','06') AND forestname LIKE '%%National Forest%%') OR forestname IN (%s)",
                 paste0("'", EXTRA, "'", collapse = ","))
url <- paste0(EDW, "?where=", enc(where), "&outFields=forestname,region&outSR=4326&f=geojson")
gj <- file.path(cache, "edw-forests.geojson")
if (!file.exists(gj)) download.file(url, gj, quiet = TRUE)
forests <- st_read(gj, quiet = TRUE) |> st_make_valid() |> st_transform(5070)
forests <- aggregate(forests["region"], by = list(forestname = forests$forestname), FUN = function(x) x[1])
cat(nrow(forests), "forests\n")

fill_holes <- function(p, min_hole) {
  rings <- unclass(p)
  if (length(rings) < 2) return(p)
  keep <- c(TRUE, vapply(rings[-1], function(r) as.numeric(st_area(st_polygon(list(r)))) >= min_hole, logical(1)))
  st_polygon(rings[keep])
}

# Elevation for a forest's box, fetched in tiles of at most TILE cells a side
# (big requests time out), cached, and joined into one raster.
TILE <- 2000
options(timeout = 300)
fetch <- function(q, f) {
  for (try in 1:3) {
    ok <- tryCatch({ download.file(q, f, mode = "wb", quiet = TRUE); TRUE }, error = function(e) FALSE)
    if (ok && file.size(f) > 1000) return(invisible(f))
    if (file.exists(f)) file.remove(f)
    Sys.sleep(5 * try)
  }
  stop("Could not download ", q)
}
dem_for <- function(name, bb) {
  bb <- bb + c(-1000, -1000, 1000, 1000)
  xs <- seq(bb[1], bb[3], by = TILE * RES); xs <- c(xs[xs < bb[3]], bb[3])
  ys <- seq(bb[2], bb[4], by = TILE * RES); ys <- c(ys[ys < bb[4]], bb[4])
  files <- c()
  for (i in seq_len(length(xs) - 1)) for (j in seq_len(length(ys) - 1)) {
    t <- c(xs[i], ys[j], xs[i + 1], ys[j + 1])
    f <- file.path(cache, sprintf("%s_%d_%d.tif", gsub("[^A-Za-z]+", "_", name), i, j))
    if (!file.exists(f)) {
      size <- pmax(1, ceiling(c(t[3] - t[1], t[4] - t[2]) / RES))
      fetch(paste0(DEM, "?bbox=", paste(round(t), collapse = ","), "&bboxSR=5070&imageSR=5070",
                   "&size=", size[1], ",", size[2], "&format=tiff&pixelType=F32",
                   "&interpolation=RSP_BilinearInterpolation&f=image"), f)
    }
    files <- c(files, f)
  }
  if (length(files) == 1) rast(files) else merge(sprc(lapply(files, rast)))
}

rows <- list()
for (i in seq_len(nrow(forests))) {
  fo <- forests[i, ]
  name <- fo$forestname
  r <- dem_for(name, as.numeric(st_bbox(fo)))
  hi <- classify(r, rbind(c(-Inf, FT5000, NA), c(FT5000, Inf, 1)), right = FALSE)
  if (all(is.na(values(hi)))) { cat(sprintf("%-45s no ground above 5,000 ft\n", name)); next }
  p <- st_as_sf(as.polygons(hi)) |> st_set_crs(5070) |> st_make_valid()
  p <- st_intersection(st_geometry(p), st_geometry(fo)) |> st_union()
  p <- st_buffer(st_buffer(p, SMOOTH), -SMOOTH)
  parts <- st_cast(st_sfc(p, crs = 5070), "POLYGON")
  a0 <- sum(as.numeric(st_area(parts)))
  parts <- parts[as.numeric(st_area(parts)) >= MIN_PART]
  if (!length(parts)) { cat(sprintf("%-45s only small pieces above 5,000 ft\n", name)); next }
  parts <- st_sfc(lapply(parts, fill_holes, MIN_HOLE), crs = 5070)
  g <- st_union(parts) |> st_simplify(preserveTopology = TRUE, dTolerance = SIMPLIFY)
  g <- st_intersection(g, st_geometry(fo)) |> st_make_valid()
  if (!inherits(g, "sfc_POLYGON") && !inherits(g, "sfc_MULTIPOLYGON")) g <- st_collection_extract(g, "POLYGON")
  g <- st_union(g)
  full <- as.numeric(st_area(fo))
  kept <- as.numeric(st_area(g))
  cat(sprintf("%-45s %5.0f%% of the forest above 5,000 ft, %4d pieces\n", name, 100 * kept / full, length(st_cast(g, "POLYGON"))))
  rows[[length(rows) + 1]] <- st_sf(forestname = name, region = fo$region,
                                    pct_of_forest = round(100 * kept / full), geometry = g)
}
res <- do.call(rbind, rows) |> st_transform(4326) |> st_make_valid()
# Clipping can leave stray lines or points beside the polygons; keep polygons only,
# one MultiPolygon per forest (web maps skip GeometryCollections).
polys_of <- function(g) {
  if (inherits(g, "POLYGON")) return(list(unclass(g)))
  if (inherits(g, "MULTIPOLYGON")) return(unclass(g))
  if (inherits(g, "GEOMETRYCOLLECTION")) return(do.call(c, lapply(g, polys_of)))
  list()
}
st_geometry(res) <- st_sfc(lapply(st_geometry(res), function(g) st_multipolygon(polys_of(g))), crs = 4326)
if (file.exists(out)) file.remove(out)
st_write(res, out, quiet = TRUE, layer_options = c("COORDINATE_PRECISION=5"))
# GDAL repairs polygons that rounding made invalid, which can bring the stray lines
# back; flatten once more. The coordinates are already rounded, so this write is clean.
res <- st_read(out, quiet = TRUE)
st_geometry(res) <- st_sfc(lapply(st_geometry(res), function(g) st_multipolygon(polys_of(g))), crs = 4326)
st_write(res, out, quiet = TRUE, delete_dsn = TRUE, layer_options = c("COORDINATE_PRECISION=5"))
cat(sprintf("Wrote %s (%.1f MB, %d forests)\n", out, file.size(out) / 1e6, nrow(res)))
