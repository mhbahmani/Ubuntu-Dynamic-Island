# AGENTS.md — Ubuntu Island working guide

## Scope and environment

- Read `docs/DEVELOPMENT.md` and `README.md` for orientation, then verify the relevant
  implementation, schemas and tests before changing code. Documentation and old
  task briefs can lag the working tree; they are not evidence that a feature is
  missing or a historical failure still occurs. Current user instructions take
  precedence over historical designs and roadmap proposals.
- Target GNOME Shell 46 on Ubuntu Wayland. Entry points under `extension/` use native St/Clutter;
  preferences use GTK/Adwaita. `metadata.json` declares Shell 46 support only.
- Keep changes scoped to the request. Do not implement future roadmap features
  without authorization. Never use sudo or weaken sandbox/privacy protections.

## Implementation map

Runtime paths in this guide are relative to `extension/`. Run development commands from the repository root.

- `extension.js` owns service construction, shared snapshots, visibility routing,
  settings handlers and teardown. `ui/island.js` owns the surface, modal input and
  expansion; `ui/card.js` owns tabs and shared page transitions; `ui/pill.js` owns
  collapsed indicators and their motion, placed by `ui/notch-layout.js` with the
  curves in `services/notch-motion.js` (see Notch motion). `prefs.js` and
  `preferences/` run outside Shell.
- Media, System, Sound and Bluetooth are enabled by default. Weather, Commute,
  Agents, Notifications and Calendar are implemented opt-in tabs. Calendar's
  module toggle is live; the other module toggles and metrics interval are read
  when enabling the extension and require a disable/enable cycle.
- Calendar date browsing, holidays, desktop events and the upcoming-event notch
  already exist. `services/calendar-events.js` owns the reader lifecycle/cache;
  `services/calendar-events-model.js` normalizes data; `helpers/calendar/` loads
  optional EDS bindings and handles source discovery, queries and recurrence.
  `ui/calendar-view.js` and `ui/calendar-agenda.js` render dates and events.
- Agents uses `services/agents.js` and the existing `helpers/agents/bridge.js`
  subprocess. `services/agents-model.js` owns session state; title monitoring and
  process checks live in `helpers/agents/titles.js` and `processes.js`.
  `services/agent-windows.js` and `agent-terminal.js` resolve window activation.
  Quick Ask uses `services/agent-launch.js` and can work with tracking disabled.
- Notifications mirrors `Main.messageTray` through `services/notifications.js`;
  `services/notifications-model.js` and `ui/notifications-view.js` provide the
  compact/grouped views. Do Not Disturb changes GNOME's `show-banners` setting;
  dismissing or clearing destroys the corresponding Shell notifications. Keep
  those effects explicit and preserve GNOME's own banner delivery.
- Sound and Bluetooth share one `BluetoothService`, started when either module
  is enabled. `services/audio-model.js` joins headphone battery data by Bluetooth
  address; it does not require the Bluetooth tab to be enabled.

## Performance first

Host responsiveness and resource use take priority over visual effects and extra
features. This extension runs inside GNOME Shell: blocking it blocks the desktop.

- Use asynchronous Gio/Soup I/O, cancellation, finite timeouts, response-size
  limits, and generation guards against late results. No synchronous network
  calls, subprocess polling loops, or unnecessary dependencies.
- Reuse existing service snapshots, caches, and timers across tabs and notch
  indicators. Hidden consumers must not keep polling or repainting. Disabled
  modules must release timers, signals, requests, and location subscriptions.
- Calendar deliberately keeps up to six data-bearing snapshots in memory and
  retains its signal-driven EDS reader for a 120-second grace period after the
  last consumer hides (`suspend()`). Reuse that lifecycle; do not add polling or
  a disk cache. Disabling events, clearing source selection or stopping the
  extension clears the cache and shuts down the reader. Bound outstanding reader
  requests, not the lifetime of an otherwise idle change subscription.
- Commute defaults to a 15-minute refresh with a 10-minute minimum. Refresh only
  while its tab or enabled notch indicator is visible; reuse fresh cached data.
- The Weather tab's realistic sky (`ui/weather-scene.js`, `services/weather-sky.js`)
  only moves, fades, scales or rotates pre-rendered layers from `assets/weather/sky`
  on one timer of at most 12 fps; never draw at runtime or add per-layer timers.
  Load only the current condition's layers, decoded for the display scale. The
  arrangement is seeded by place, day and condition and never reshuffles per
  visit; drift and rain slant follow the reported wind, never a random direction;
  time follows the clock so the sky moves on while hidden. Only night events
  (a star glint, a meteor, or nothing) are random. Pause when hidden or scrolled
  away (check visibility from layout, not screen position, which is wrong while
  the island opens) and respect reduced-motion and power-saving settings. Keep collapsed
  weather icons static. Skip per-tick writes that do not change a whole pixel,
  and avoid per-frame layout work.
- Disconnect signals, release modal grabs, and restore the calendar on disable,
  including partial enable failures. Test repeated enable/disable and hidden states.
- Performance budgets are targets, not measured guarantees. Report what was
  actually verified, including any untested hardware or live-provider behavior.

## Providers, privacy, and fallbacks

- Use https://github.com/public-apis/public-apis for API discovery. Verify current
  capabilities, regional coverage, terms, quotas, and pricing in provider-owned
  documentation before choosing or changing a service. Directory inclusion does
  not establish that a service is free, reliable, or traffic-aware in Iran.
- Keep independent provider fallbacks; prefer an Iranian option when suitable.
  Distinguish keyless access from an account-based free allowance. Do not activate
  paid services or embed shared credentials. Store API keys in the desktop keyring.
- Never log API keys, authenticated URLs, or precise private routes. Show baseline
  ETA and stale data honestly; do not manufacture traffic corrections or claim
  parity with Google Maps without a real comparison.
- Current location requires explicit permission. Never enable system location
  services automatically or silently substitute a saved start for live location.
- Keep map selection in the native preferences editor, outside Shell. Do not
  reintroduce WebKit sandbox workarounds. See `docs/GUIDE.md`.
- Calendar reads explicitly selected EDS sources; GNOME Online Accounts/EDS own
  authentication and remote synchronization. Keep optional ECal/EDataServer/
  ICalGLib imports inside the reader process, and keep date browsing usable when
  bindings are missing. Do not add OAuth, direct Google requests or event writes.
  Preserve complete/partial/offline distinctions and exclusive all-day end dates.
  The reader uses ECal's no-wait connection sentinel to read existing cached data;
  do not restore per-source waits for remote connectivity.
- Agent hooks and the private local broker carry bounded status/identity metadata,
  not prompts, tool arguments or transcripts. Preserve socket ownership checks,
  literal launch arguments and unrelated user hooks during integration setup.

## Tab layout

- Keep the expanded island the same width when switching tabs or sections.
  Every tab and subview keeps the regular 248px height, except list tabs
  (Notifications, Agents), which follow their content between that height and
  the `expanded-max-height` setting, then scroll. Use spare space for useful
  content (especially the Agents prompt). The tab bar heads the card so height
  changes never move it; keep navigation fixed and overflow reachable.
  The standalone shortcut Quick Ask is intentionally a separate compact surface.
- Aim for the common tab layout to fit without scrolling. Improve grouping,
  spacing and progressive disclosure before adding more height or scroll areas.
- Preserve readable text and usable controls; never hide or clip overflow to
  make a tab appear to fit. Keep scrolling available for long lists, enlarged
  text and small displays, with navigation and primary actions outside it.
- Verify native layouts at narrow and default card widths, 100% and 200% scale,
  and enlarged text. Check that overflowing content remains reachable.

## Design and interaction

- Keep Ricelin’s compact artwork-and-controls composition and separate module
  tabs. Defaults are Graphite, 98% tint opacity and 60% matte tone, with Noto Sans
  and Persian font fallbacks. Preserve the selectable theme palettes rather than
  imposing Graphite's vermilion accent on every theme.
- Theme and background opacity preferences apply live. Keep text fully opaque.
- Palettes live in `services/themes.js`: each theme is a dark tint gradient and
  one accent; all other tokens are derived. Append themes to preserve preference
  ordering; saved `color-theme` values are string IDs, so keep existing IDs stable.
  Add the schema choice, then run `node scripts/generate/theme-css.mjs` to regenerate the
  stylesheet block. Tests enforce contrast (text ≥ 7:1, secondary/accent ≥ 4.5:1,
  button text ≥ 4.5:1) and that the generated CSS is current. Never hand-edit it.
- The System tab shows CPU, memory and disk as rings (`ui/gauges.js`), per-core
  bars and a swap bar, all fed by the existing metrics sampler. Only network keeps
  a history chart: two 60-sample typed buffers on a shared automatic scale, with
  download above the baseline and upload below; reset on interface changes.
  Never add a per-frame animation, independent polling, or hidden repaint loop;
  gauges repaint only when a mapped value changes.
- CPU temperature and home-disk usage are tab-only details: `SystemMonitor`
  reads them only while `setDetailActive()` reports the System tab visible
  (temperature each sample, disk statfs at most every 30 s). The hwmon CPU
  sensor is probed once; without one, the temperature stays hidden.
- Notch bandwidth uses raw rates with `compactRate()` in `services/format.js`.
  Reserve fixed widths from worst-case templates in `ui/pill.js`, recomputing
  for font/style/scale changes rather than the current traffic value. Keep full
  rate descriptions accessible and verify width stability at unit boundaries.
- Keep navigation outside scrolling content so switching pages leaves the
  footer stable. Preserve device rows and focus across service updates.
- Keep per-session actions in an anchored menu; do not add intermediate options
  or window-chooser pages. Window activation requires an unambiguous process match
  or verified terminal metadata that disambiguates that process; recheck terminal
  identity on activation. Do not infer ownership from project/title similarity.
  Expire inactive records and check process liveness lazily when opening Agents,
  never through a cleanup timer or a new background worker.
- Agent session titles remain separate from cwd/project fallbacks. Monitor title
  metadata only while the list is visible, using the existing bounded reads and
  directory monitors. Waiting for children/background tasks is distinct from
  finished and must not trigger completion notifications or Clear finished.
  Parent attribution requires verified session/process identity, including PID
  birth tokens; shared windows, directories and titles are insufficient.
- The idle notch has no “Island” label or placeholder music icon. Playing and
  paused tracks remain available; stopped registrations do not. Playing media
  without metadata uses the player/URI fallback title.
- The notch stays its own surface. Blend style only borrows the top bar's
  color and height while collapsed; auto-hide (an exclusive notch style)
  moves it above the screen edge,
  never behind the bar. Reveal only for a resting pointer (sweeps restart the
  wait), a click, the shortcut or a peek; track the pointer with the reveal
  zone's events, never by polling. See `ui/auto-hide.js`.
- The media title eye toggle and middle-click on the notch change only the
  collapsed title (`pill-show-title`); keep the playback icon visible.
- Keep secondary System values compact: load average beside the CPU heading,
  memory as “3.5 of 7.8 GB”; omit “load” and “used”, keep the percentage inside
  each ring, and preserve accessible labels.
- Rings are sized in em so the percentage fits at enlarged text; verify tiles
  at narrow card widths and enlarged text, and that nothing is ellipsized or
  crosses the card edge.
- Opening focuses the surface; Tab then enters the controls. The selected tab
  shows its theme accent (icon colour and one shared `ubuntu-island-tab-slider`
  marker that glides between tabs at 75% of the opening duration, instant with
  reduced motion, snapped on layout changes). The incoming page fades in and
  settles from the selected tab's side on the same timing through one shared
  transition; never add per-tab copies. Per-tab markers are only for
  keyboard focus on unselected tabs; the selected tab's own marker stays clear
  even when focused, so no second line appears before the slider arrives.
  Never show selection as a ring or button shadow.
- Focus rings, headings and the navigation bar use theme tokens (`focus`,
  `heading`, `bottom`/`accent`) from `services/themes.js`; never hardcode them.
- Opacity supports 0–100% and only sets the tint layer's alpha (never the
  container). Handle zero alpha without dividing by zero; matte tone sets blur
  strength and gradient flatness, never final alpha or the opacity range. Tab markers are separate actors,
  not rounded shadows that change with focus.
- Opening preferences keeps the panel open and suspends its modal grab and
  hover-close behavior. Track the actual preferences window by title (including
  late title updates), reuse the watcher when raised, and clean up on failure,
  close, and disable. Do not add continuous window polling.
- Use explicit hover, focus, selected, disabled, pending, and error states.
  Respect reduced motion and interrupted animations.
- Use the accepted notch expansion as the baseline for future features and
  animations, including any later tab transitions. Preserve centered movement,
  stable text layout, restrained scaling, smooth deceleration and continuous
  reversals. Reuse native transitions and respect both reduced-motion settings.
  Use `ui/island.js`, the shared transition in `ui/card.js`, and
  `tests/fixtures/motion-check.js` as the implementation and regression baseline.

## Notch motion

Every change to the collapsed notch's width or content animates through one
shared system, so new items and features must plug into it rather than adding
their own animations. Implementation: `ui/island.js` (`_resizeCollapsed()`,
`_glideMs()`), `ui/pill.js` (`_motion`, `_resize`, `_morphLabels`),
`ui/notch-layout.js` and `services/notch-motion.js`.

- The surface glides between collapsed widths from the centre on
  `EASE_IN_OUT_CUBIC` for `_glideMs()` (animation duration × `GLIDE_SCALE`).
  Item motion runs on one `Clutter.Timeline` per glide with the same duration
  and `glideCurve()`, and restarts from the current pose when interrupted.
  Never add a separate easing, duration, JS timer or per-item copy.
- Items keep their natural widths; labels never reflow per frame. Entering and
  leaving items change `presence`; items whose text changes in place glide a
  `span` with their leading edge fixed while a ghost of the old text fades out.
  Each item is clipped to its share of the row, so nothing overlaps a
  neighbour or crosses the border. Leaving content stays visible until its
  space has nearly closed; never let it vanish before the notch shrinks, or
  appear before its space opens.
- New notch items: add the group to `groups` and `_items` in `ui/pill.js` so it
  enters and leaves automatically. Register every label whose text can change
  while shown in `_morphLabels`. Update a leaving item's text only while it is
  visible, so it fades out with its last content. Set group opacity through
  `_setOpacity()`, never directly, so stale or dimmed states compose with fades.
- Detect in-place changes by comparing text. In `render()`, read only stored
  allocations (`actor.allocation`); calling `get_preferred_width()` or
  `get_allocation_box()` mid-render (for example right after a style-class
  change) leaves Clutter's size caches stale. `make smoke`'s rate-width check
  catches this.
- Snap with no motion when `_islandMotionMs()` is 0: animations disabled,
  GNOME reduced motion, power saver (`powerSaverActive()` in `ui/power.js`),
  a hidden or concealed notch, or any state other than collapsed. The surface
  also snaps on a scale change. Opening settles item motion first
  (`_islandSettle()`).
- Takeovers that replace the notch content (such as a future touch prompt)
  reuse the same glide and fades and follow these rules.
- Changing motion: update `tests/notch-motion.test.mjs` (curves, slots, clip
  regions) and `tests/island.test.mjs` (surface glide and snapping), extend
  `checkGlide`/`checkInPlace` in `tests/fixtures/motion-check.js`, then run
  `python3 tests/preview.py --check-motion --headless --defaults` and
  `make smoke`. Look at a mid-glide capture, not only the assertions.

## GNOME integration constraints

- Preferences import `ExtensionPreferences` from
  `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js`.
  The lowercase Shell resource path is wrong for the preferences process.
- Scale explicit actor dimensions by `St.ThemeContext.scale_factor`, matching
  CSS lengths. Recalculate on scale and monitor changes.
- Matte tone is real background blur: one `IslandBackdrop` (`ui/backdrop.js`)
  with `Shell.BlurEffect` in `BACKGROUND` mode, below the tint layer and content.
  Never `ACTOR` mode, `backdrop-filter`, or wallpaper screenshots. It runs only
  during non-collapsed surface states with matte > 0 and opacity < 100. Rounded
  corners use non-overlapping slices from `backdropSlices()`. Background blur reads back the
  framebuffer, so partial repaints must be widened: call `invalidateBackdrop()`
  from new periodic updaters. Verify mixed-monitor setups before claiming support.
- Gvc has no synchronous UI-device list. Seed from sinks and maintain devices
  with output signals. Filter unavailable ports using `has_ports()` and
  `port_available`, retaining the active output and portless devices. Watch
  availability changes. `change_output()` takes a device, not an ID.
- Reuse Shell’s mixer singleton; never close it on extension disable.
- Keep Gvc refreshes coalesced through `AudioService._queueSync()`'s cancellable
  idle. Native card updates replace borrowed profile pointers before all device
  signals finish; reading profiles synchronously inside those signals can crash
  Shell. Only describe profiles once the mixer is READY. Preserve the regression
  coverage in `tests/audio.test.mjs`.
- Match headphone batteries using normalized Device1 addresses and recognized
  Gvc sink names, never aliases. Unknown, disconnected or ambiguous matches stay
  hidden; 0% is valid. Preserve device/control identity and focus on battery updates
  and BlueZ property invalidation. Do not add a battery polling timer.
- Use `Main.pushModal` and `captured-event` for dismissal. Detect outside
  presses by transformed geometry; event sources can be retargeted by the grab.
- `addChrome` supports `trackFullscreen`, `affectsStruts`, and
  `affectsInputRegion`. It does not support `visibleInFullscreen`.
- St supports gradients, letter spacing, and tabular figures. Icon size is a
  GObject property, not CSS. `Clutter.Actor.ease()` is a GJS override; its
  `onComplete` runs only for finished transitions. Avoid `delay`: timeline
  delays use a wall-clock source and can lose to frame-clock progress (a
  delayed fade never started in the nested preview); stagger with curves.
- Calendar relocation uses private panel boxes; test other panel extensions.

## Installation and packaging

- Whenever adding, renaming, moving, or removing a runtime module or asset,
  update `scripts/install.sh` and `scripts/build.sh` as needed so both deliver the
  complete runtime.
- Keep only GNOME entry points (`extension.js` and `prefs.js`) in the extension root. Shell
  components belong in `ui/`, GTK preferences in `preferences/`, service/model
  code in `services/`, subprocess helpers in `helpers/`, and assets in `assets/`.
  Both scripts copy those directories recursively. Development/test helpers
  belong under `scripts/` or `tests/`; build ZIPs belong in ignored `dist/`.
- If new runtime files live outside the existing copied directories, explicitly
  include them in both scripts. Update other copy paths used by previews/tests.
- Run `node --test tests/install.test.mjs` and verify ZIP contents after changing
  runtime file layout. A successful source preview does not verify installation.
- Keep installation per-user and preserve the previous install. Test with a
  temporary `XDG_DATA_HOME` and `INSTALL_DEPS=0`; never replace the user's install
  or install system packages merely to run tests.
- Retain retired GSettings keys as deprecated compatibility entries when removing
  controls. Shell can re-enable cached JavaScript against the newly installed
  schema before logout; removing keys can break the running desktop extension.

## Verification and installation

When diagnosing the installed extension, first compare the relevant installed
files with the working tree; checking only `extension.js` can miss stale modules:

```sh
diff -q ~/.local/share/gnome-shell/extensions/ubuntu-island@mhbahmani.github.io/extension.js extension/extension.js
cat ~/.local/share/gnome-shell/extensions/ubuntu-island@mhbahmani.github.io/metadata.json
```

From the repository root:

```sh
make help
make check
make prefs-test
make weather-cache-test
make media-test
make agents-test
make smoke
make build
# Aggregate: check, prefs-test, weather-cache-test, media-test, smoke, build
# (make check already discovers the agents Node tests):
make verify
```

`make preview` opens an interactive nested GNOME window with all modules and
sample data, collapsed by default. It copies desktop presentation preferences;
`PREVIEW_ARGS="--defaults"` selects fixed demo settings and populated indicators.
Preview changes stay isolated. Sample device controls are simulated.
`make preview-offline` and `make preview-offline-edge` exercise the
connection designs without changing the host network;
`make preview-live` uses live weather/routes/metrics but simulated device controls.
Neither installs nor requires logout. Restart the preview after source edits.
`make preview-headless` saves a screenshot.

For focused native checks, use `python3 tests/preview.py --help`: available modes
include `--check-audio`, `--check-calendar`, `--check-notifications`,
`--check-commute`, `--check-motion`, `--check-input` and `--check-full`.
For example: `python3 tests/preview.py --check-audio --headless --defaults --duration 30`.
Choose the check relevant to the change; do not treat one focused pass as proof
that the full suite or hardware integrations pass. Windowed previews default to
200% scale; headless `--scale` is unsupported (native check fixtures exercise scale
changes themselves). Check supported flags before composing commands.

The smoke test uses a private headless GNOME session and fixture data. It
checks rendering, idle media, artwork decoding, repeated pointer hover/clicks,
200% scaling, rapid toggles, outside dismissal, Escape, and disable cleanup.
Artifacts stay in its printed `/tmp/ubuntu-island-smoke-*` directory. Keep
only README-linked example screenshots in the repository.

Record actual results and skips; historical validation is not a current pass.
Automated checks do not establish physical mixed-monitor rendering,
HDMI hotplug/routing, live MPRIS control, Bluetooth, suspend/resume, or fullscreen
behavior. Run the [hardware acceptance checks](docs/DEVELOPMENT.md#hardware-acceptance)
before claiming those pass.

`make install` (via `scripts/install.sh`) first checks Calendar dependencies and
may invoke `pkexec apt-get` for missing `gir1.2-ecal-2.0` and
`gir1.2-edataserver-1.2`. `make install INSTALL_DEPS=0` skips that system step.
The extension install itself rejects root, backs up the previous per-user
installation, and installs the desktop launcher and bundled Vazir fonts.
Under Wayland, log out and back in to load changed code; never restart Shell with Alt+F2 `r`.
Use `journalctl --user -b` to inspect extension errors.

## Git hygiene

- Commit only when asked, and stage only files or hunks changed for that task.
- Make a separate focused commit for each logical change. Keep commit messages
  short, human-written in tone, and imperative. Use Conventional Commits such as
  `fix(weather): balance notch icons`, `feat(ui): choose the opening tab`, and
  `docs: refresh development guides`. Avoid vague subjects and AI boilerplate.
- Never add `Co-authored-by` or assistant attribution trailers/messages.
- When a branch is needed, use a short descriptive name such as
  `feat/commute-eta`, `fix/notch-spacing`, or `docs/development-guide`.
- Review staged diffs and run checks appropriate to the change before committing.
  Preserve unrelated user edits. Never push or open a PR unless requested.
- Keep build ZIPs, compiled schemas, caches, and loose diagnostic captures out of
  commits. Remove obsolete generated files when requested, using explicit paths.
  Preserve user reference screenshots and README-linked assets; avoid broad cleans.

## Releases

- Release only when asked. Bump `version` in `extension/metadata.json` in a
  `chore(release): vX.Y.Z` commit, run the local checks and `make build`, then
  push `master`.
- Wait for the GitHub Actions run for that exact commit to finish with
  conclusion `success` before tagging or publishing. If it fails, fix the
  cause, push, and wait for a green run on the new head; never release over a
  red, cancelled or still-running pipeline, and never move a published tag.
- After the green run, tag that commit (`v.X.Y.Z`, matching earlier tags),
  push the tag, and publish release `vX.Y.Z` with the built ZIP attached as
  `ubuntu-island-X.Y.Z-shell46.zip`. Keep earlier releases' notes layout and
  link that green CI run.

## Scope of follow-up work

Read-only desktop Calendar events, agent titles/waiting/parent attribution,
Notifications, themed charts/notch and backdrop blur are already implemented.
Do not replay old plans or task briefs as new work. Inspect the relevant source
and tests, then implement only the requested change. Source and fixtures establish
implemented behavior; live Google synchronization, provider accuracy and physical
hardware behavior require separate acceptance evidence.
