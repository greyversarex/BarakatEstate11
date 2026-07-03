---
name: Barakat listing geolocation
description: Geolocation is opt-in; (0,0) is the "no location" sentinel; real-precision comparison gotcha.
---

# Listing geolocation is opt-in, (0,0) = "no location"

Listings have `latitude`/`longitude` (`real` columns). Geolocation is **opt-in** via a
checkbox in the admin form (`LocationSection` in `UserDashboard.tsx`), **OFF by default**.
When off, the form stores `(0, 0)`.

**Why (0,0) and not NULL:** the public map's `isValidLatLng` (aura-source.js) already
treats `(0,0)`, null, and out-of-range as invalid and renders no marker. So `(0,0)` is the
established sentinel for "not on the map" — reuse it, don't add a nullable column or a
non-zero default. **Never** set a real-coordinate default (the old `38.5598/68.787`
Dushanbe-center default is exactly what made hundreds of listings pile on one point).

**How to apply:** keep column defaults at `0`. New insert paths that omit coords are fine
(default 0 = no map marker). Checkbox initial state = `hasValidCoords(lat,lng)`.

## real-precision comparison gotcha
`latitude`/`longitude` are Postgres `real` (single precision). An exact
`WHERE latitude = 38.5598` against the **double** literal **never matches** (verified:
returns false). To match a specific stored float exactly, **cast the literal to `real`**:
`WHERE latitude = 38.5598::real`. Do NOT use a tolerance range (`abs(lat-x) < eps`) for
"reset the old default" cleanups — it can clobber legitimate nearby coordinates.
