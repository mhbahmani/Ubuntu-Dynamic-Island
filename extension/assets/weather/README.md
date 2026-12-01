# Weather artwork

## Realistic sky (`sky/`)

The Weather tab's background is built from pre-rendered layers made for this
project by `scripts/generate/render-sky-assets.mjs`: soft clouds in three tones
(light, dark, night; four shapes each), seamless rain and snow tiles in two
depths, two star fields, the sun (core, glow, rays), the moon, a star glint and
a meteor. `sky/manifest.json` records each layer's logical size and rendered
density (clouds 1.5×, sun glow and rays 1×, everything else 2×).

At runtime `ui/weather-scene.js` only moves, fades, scales or rotates these
images on one timer of at most 12 fps; nothing is drawn in Shell. Each layer is
decoded for the current display scale, and a condition loads only its own layers.
The arrangement (cloud shapes, mirroring, sizes and heights) is seeded by the
place, day and condition, so reopening the tab shows the same sky. Clouds drift
and rain slants with the reported wind direction and speed, and time follows
the clock, so the sky has moved on when you come back. Clear and partly cloudy
nights also get occasional random star glints or a meteor, or nothing.
See `services/weather-sky.js`.

Regenerate from the repository root with Chrome, Node and Python/Pillow
(development dependencies only):

```sh
node scripts/generate/render-sky-assets.mjs
```

Set `CHROME` if Chrome is not at `/usr/bin/google-chrome`. Seeds are fixed, so
the output is reproducible. Keep each PNG under the 2 MiB artwork loader limit
and keep `ASSETS` in `ui/weather-scene.js` consistent with the manifest.

## Notch and forecast icons (`notch/`)

Static full-color derivatives of [Meteocons](https://github.com/basmilius/meteocons)
by Bas Milius, MIT licensed; see [LICENSE](source/LICENSE). The original SVG
files from `@bybas/weather-icons@2.0.0`
(`https://cdn.jsdelivr.net/npm/@bybas/weather-icons@2.0.0/production/fill/all/`)
are retained in `source/` unchanged. The same icons appear in the collapsed
notch and in the Weather tab's hourly forecast.

Animation tags are removed and the viewBox is cropped for small icons. Clouds
remain pale blue/white beside the yellow sun; rain, snow and night scenes
retain their own colors. All cloud-bearing icons share the same cloud
transform. The daytime sun is enlarged and the night moon shifted left/up so
each remains visible. The common cloud scale is 0.99225, centered consistently
across conditions. The sun is shifted slightly right/down behind the cloud.

A static icon cannot show falling motion, so precipitation hangs below the
cloud instead of at the animation's start point, which overlaps the cloud's
edge: three slanted teardrops for rain and five round flakes for snow. Each
icon is cropped to a square viewBox centered on its rendered ink; the
precipitation icons are re-measured with Chrome on each run.

```sh
node scripts/generate/render-notch-icons.mjs
```
