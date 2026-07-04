---
name: Barakat sharp OOM on 1GB VPS
description: Why iPhone listing saves intermittently failed with "Failed to fetch" and the memory ceiling fix
---

# Sharp OOM on the 1 GB production VPS

Intermittent "Failed to fetch" when saving a listing (especially from iPhone) is a
network-level failure = the API container died mid-request, NOT an HTTP error.

**Root cause:** sharp/libvips defaults to an in-memory cache + one worker thread
per CPU core. On the 1 GB Timeweb VPS (db + api + caddy co-located), decoding heavy
iPhone HEIC/HEVC photos — often several gallery photos processed sequentially in one
save — spiked peak RAM past the box limit. Kernel OOM-killed `api` (compose
`restart: unless-stopped`), connection reset → browser shows "Failed to fetch".

**Fix:** at module load in `objectStorage.ts`, `sharp.cache(false)` +
`sharp.concurrency(1)` → hard, predictable memory ceiling. Trades a little
throughput for stability. Correct posture for any memory-constrained host.

**Why:** JPEG decode is cheap; HEIC/HEVC decode is memory-heavy, which is why the
failures were iPhone-specific and intermittent (only heavy/multi-photo saves).

**How to apply / confirm:** OOM signature in prod logs = container exit code 137,
api restart count climbing, kernel `Killed process`/`Out of memory` (dmesg).
Extra resilience on 1 GB boxes: ensure swap is enabled (no redeploy needed).
Do NOT restore sharp defaults or raise concurrency on this deployment.
