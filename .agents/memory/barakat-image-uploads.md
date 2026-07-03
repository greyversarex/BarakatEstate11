---
name: Barakat image upload pipeline
description: How admin photo uploads work — multipart + server-side sharp normalization; why it's built this way and the prod constraint.
---

# Image upload pipeline (admin listings)

Admin (`barakat-admin`) uploads photos to `POST /api/admin/upload`. The client sends
the **raw file as multipart/form-data** (field `file`), NOT base64 JSON.

**Why multipart, not FileReader/base64:** the old client read files with `FileReader`/canvas
into a base64 data URL. That intermittently failed with "Не удалось прочитать файл" (iOS
Safari FileReader bug, large files, memory pressure) and couldn't handle iPhone HEIC (browser
can't decode it to canvas). Multipart streams bytes directly — no read step to fail.

**Server normalization (`api-server/src/lib/objectStorage.ts` `normalizeImage`):** every upload
is decoded by **sharp/libvips** (accepts JPEG/PNG/WebP/GIF/AVIF/TIFF/BMP + HEIC/HEIF),
auto-rotated by EXIF, downscaled to 1920px longest edge, re-encoded as progressive mozjpeg
JPEG (~q82), metadata stripped. Output is always `<uuid>.jpg`. Non-image bytes → `UnsupportedImageError` → 400.

**SVG still banned** — sharp would rasterize it, but we reject `format === 'svg'` to avoid any
untrusted-SVG decode risk (stored-XSS lineage, see barakat-object-storage.md).

**Serving:** `/api/storage/objects/*` sends `Cache-Control: public, max-age=31536000, immutable`
(filenames are unique UUIDs, so safe forever) — big repeat-load speedup.

**The base64 JSON path is kept as a fallback** in the upload route for older callers.

## Production constraint (important)
`sharp` is a **native** module and is in esbuild's `external` list, so it is NOT in the
`dist/index.mjs` bundle. The prod API Docker stage (`deploy/Dockerfile` target `api`) must
therefore `npm install sharp@<version>` in the runtime image (node:24-slim / glibc — prebuilt
binary bundles libvips+libheif for HEIC). If you bump the sharp version in
`artifacts/api-server/package.json`, bump it in the Dockerfile too or prod upload breaks with
a missing-module error.
