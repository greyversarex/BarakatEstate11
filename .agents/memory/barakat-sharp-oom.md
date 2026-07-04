---
name: Barakat "Failed to fetch" on listing save (iPhone)
description: Real root cause of intermittent upload failures — client-side mobile upload aborts, NOT server OOM
---

# "Failed to fetch" when saving a listing from iPhone

Intermittent "Failed to fetch" on listing save is a **client-side network abort**,
NOT a server crash. Production logs proved it: api container 26h uptime with zero
restarts, monotonic request ids (no restart), no kernel OOM, swap already enabled
(2 GB), and NO 4xx/5xx — every `POST /api/admin/upload` returned 200, every save
201. But one upload took 24.8 s, and Caddy logged many `aborting with incomplete
response / http2: stream closed` warnings on image requests, all from iPhone Safari.

**Root cause:** the admin (on a phone) uploaded the *raw* multi-MB HEIC original.
Over a flaky mobile link the upload is slow; when the connection hiccups mid-upload
the request dies and the browser surfaces "Failed to fetch". Intermittent because it
depends on signal + photo size.

**Fix (client-side, barakat-admin):** before uploading, downscale the photo in the
browser via `<img>` + `<canvas>` to ≤1920px, re-encode JPEG q0.82 (skip files
≤600KB; fall back to the untouched original on any decode failure, e.g. HEIC on a
desktop browser); paint a white canvas base first so transparent PNG/WebP don't
flatten to black; plus one automatic retry of the upload fetch on a transient
network error. Server still normalizes whatever it receives, so this is a pure
speed/resilience win. `<img>` decode applies EXIF orientation natively (Safari
decodes HEIC too), so portrait shots stay upright.

**Also done (harmless hardening, not the cause):** `sharp.cache(false)` +
`sharp.concurrency(1)` in api objectStorage.ts to cap memory on the 1 GB VPS.

**Why:** the failure never reached the server as an error — it's the upload never
completing. Shrinking the payload from megabytes to a few hundred KB collapses the
window for a mobile abort.

**How to apply / debug next time:** don't assume OOM. Pull prod docker logs; check
api uptime/restart count + kernel OOM + swap FIRST. If the api is healthy and the
only signals are slow uploads + client-cancelled streams, it's the client/network,
so fix upload size on the client — not the server.
