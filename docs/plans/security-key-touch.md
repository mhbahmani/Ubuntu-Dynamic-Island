# Plan: security key touch prompt in the notch

Status: proposal, not implemented. Written 2026-11-26 for a later session.
Read `AGENTS.md` first; this plan follows its performance, privacy, motion and
packaging rules. Verify the current source before relying on any detail here.

## Goal

When a YubiKey is waiting for a touch, the collapsed notch glides wider and asks
for it, in place of the detector's separate popup window. When the touch
lands (or the request ends), it glides back to whatever it showed before.
It should feel like the notch expansion that already exists: centred, calm,
minimal, and instant when motion is off.

Reference for the feel: the Touch ID sheet in omarchnix
(`pkgs/plugins/touchid/TouchId.qml` in github.com/Th0rgal/omarchnix). Useful
ideas from it: a header naming the requesting app, a slow breathing glyph while
waiting (1.2 s in-out sine), width/height easing with ease-out cubic
(about 220/240 ms) and a content fade of about 140 ms. Do not copy its artwork
or fingerprint drawing; this is a security key, not a fingerprint reader.

## What the detector provides (verified 2026-11-26)

Source: `/home/mohammadhosein/Projects/open-source/yubikey-touch-detector`
(the user contributes to it). It runs on this machine as the
`yubikey-touch-detector.service` user unit and also has a `.socket` unit.

1. **Unix socket, on by default.** `$XDG_RUNTIME_DIR/yubikey-touch-detector.socket`
   (it is turned off by `--no-socket`). Every connected client receives
   fixed 5-byte frames (`notifier/message.go`, `notifier/unix_socket.go`):

   | frame   | meaning |
   | ------- | ------- |
   | `GPG_1` / `GPG_0` | gpg-agent smartcard operation started/stopped waiting (gpg sign/decrypt, ssh through gpg-agent) |
   | `U2F_1` / `U2F_0` | FIDO/U2F request (WebAuthn, pam-u2f sudo, `*-sk` ssh keys) |
   | `MAC_1` / `MAC_0` | HMAC challenge-response |

   With the `.socket` unit, connecting also starts the service.
2. **D-Bus, opt-in (`--dbus`, `YUBIKEY_TOUCH_DETECTOR_DBUS=true`).** Name and
   interface `com.github.maximbaz.YubikeyTouchDetector`, path
   `/com/github/maximbaz/YubikeyTouchDetector`, `u` properties `GPGState`,
   `U2FState` and `HMACState` with `PropertiesChanged` (`notifier/dbus.go`). It is
   not enabled on this machine today.
3. **Neither channel carries the request details.** The "SSH to
   git@github.com (…) from Cursor" or "requested by Brave" text
   (`notifier/context.go`, `TouchContext`/`DetailsData`) only reaches desktop
   notifications and the built-in popup. Showing it in the notch needs an
   upstream change (Phase 3).
4. **A stop frame does not mean success.** `*_0` only says the operation stopped
   waiting: it was touched, cancelled or timed out. The island must not show a
   "Verified" check it cannot know about.

The user's `~/.config/yubikey-touch-detector/service.conf` currently has
`POPUP=true` and `NOTIFY=false`. The extension must never edit that file.
Preferences may suggest turning the popup off so the prompt does not appear twice.

## Experience

### States

| State | Notch shows |
| ----- | ----------- |
| idle | normal notch, untouched |
| waiting | touch takeover: key glyph (breathing) + "Touch your key" + muted detail |
| leaving | takeover fades, notch glides back to the normal content |

Several reasons at once (e.g. GPG and U2F) form one waiting state. Its text
names all of them.

### Minimal look

- One row and one line, at the regular collapsed height. No new card, no buttons
  in the notch, no progress bar or timer.
- Left: a generic symbolic security-key glyph, as a premade SVG in
  `extension/assets/notch/security-key-symbolic.svg` (not the Yubico logo).
  Colour it with the theme `accent` token from `services/themes.js`. Never
  hardcode a colour, and keep the text fully opaque.
- Primary text: "Touch your key" (theme text colour, same font as the notch).
- Secondary text, muted (`secondary` token), separated by a thin dot. Use
  Phase 3 details when present, else a fallback from the reason:
  - GPG: "Signing or SSH"
  - U2F: "Security key sign-in"
  - HMAC: "Challenge-response"
  - several reasons: join them, e.g. "Signing or SSH · Security key sign-in"
- With details, an app header can lead, like omarchnix: "Cursor · SSH to
  git@github.com". Ellipsize the details at a width cap (about 260 px × scale,
  inside the existing notch maximum). Never clip a label silently.
- The takeover replaces the indicators while it is shown. They return as they
  were afterwards.

### Motion

Everything uses the user's `animation-duration` setting and the existing native
transitions. With motion off, everything snaps.

1. **Enter.** The indicators fade out (about 40% of the duration, ease-out quad,
   as in `Pill._fadePeek`). The takeover row becomes the notch content, and the
   surface glides to its width with the collapsed-width glide already in
   `IslandSurface._resizeCollapsed()` (ease-out cubic, centred, content laid out
   once with no per-frame reflow). The row fades in over the remaining time.
   Use curves instead of `delay` (see the `ease()` notes in AGENTS.md).
2. **Waiting.** The glyph breathes: opacity 255 → about 140 → 255, 1.2 s each
   way, in-out sine. Build it as one native `Clutter.KeyframeTransition` or
   PropertyTransition with `repeat_count: -1` and auto-reverse, the same pattern
   as the media title scroll in `ui/media-title.js`. No JS timers. Stop it when
   the request ends, the notch is unmapped or expanded, and under reduced motion
   or power saver; the glyph then stays at full opacity.
3. **Leave.** On the last `*_0`, wait a short linger (about 300 ms, one
   cancellable timeout) so back-to-back operations do not make the width jump
   (`git commit -S` and pushes often fire several). A new `*_1` inside the
   linger cancels it and keeps the takeover. Then fade the row, restore the
   indicators, and let the glide narrow the notch.
4. **Interruptions.** A new reason mid-enter retargets the glide (already
   supported). Opening the island mid-glide continues from the current size
   (already tested).
5. **No motion.** `disable-animations`, GNOME reduced motion
   (`St.Settings.enable_animations`), power saver (`powerSaverActive()` in
   `ui/power.js`), and a hidden or concealed notch all snap and do not breathe.

### Interaction

- **Click on the notch while waiting** opens the island as usual. Phase 2 adds a
  compact detail view, like the separate Quick Ask surface: a larger glyph, the
  reasons, the full details and a "Dismiss" button. Without Phase 2, a click
  opens the normal card.
- **Dismiss** (Escape on the focused notch, middle-click on the takeover, or the
  Phase 2 button) hides the prompt for the current request only. It never cancels
  the operation, never kills processes, and never sends anything to the
  detector. A later `*_1` after everything has stopped shows the prompt again.
- **Auto-hide notch style.** While waiting the notch stays revealed. Add an
  explicit hold to `ui/auto-hide.js` (for example `pin(owner)`/`unpin(owner)`
  next to `hold(duration)`) instead of renewing a timed hold.
- **Notification peeks.** The touch prompt wins: end a running peek and skip new
  ones while waiting (`Pill.endPeek`, `_peekNotification` in `extension.js`).
- **Island open when a touch starts.** Do not force it closed. Recommended: show
  a small accent key chip with an accessible label in the card's fixed tab bar
  area, and the full takeover after the island collapses if the request is still
  waiting. Confirm this choice with the user before building it.
- **Accessibility.** Add "Security key is waiting for a touch: <text>" to the
  pill's accessible name (`Pill._updateDescription`). Remove it when the request
  ends.

## Architecture

New modules go in the existing copied directories, so `scripts/install.sh` and
`scripts/build.sh` need no new copy rules. Still run the install test and check
the ZIP contents.

| File | Role |
| ---- | ---- |
| `extension/services/security-key-model.js` | Pure logic with no `gi://` imports, so Node tests can import it: parse frames (`GPG_1` → `{reason: 'gpg', active: true}`, ignore anything unknown), reduce the active reason set, the linger/dismiss rules, and the label/fallback/accessible text. |
| `extension/services/security-key.js` | `SecurityKeyService`: connects with `Gio.SocketClient` to a `Gio.UnixSocketAddress`, reads frames with async `read_bytes_async` (5-byte frames, buffer partial reads, cap the buffer), and emits `{connected, reasons, details}` snapshots. Uses a cancellable and a generation guard like `services/agents.js`. |
| `extension/ui/pill.js` | Touch takeover row in the pill `face` (the BinLayout that already layers `content` and `peek`). Unlike the peek, its natural width drives `_islandMinimumWidth()` while active, so the surface glides to it. Cross-fades with `content`. |
| `extension/ui/touch-glyph.js` (optional) | Small helper that owns the breathing transition and its stop conditions, if `pill.js` gets crowded. |
| `extension/extension.js` | Builds and starts the service when the module is enabled and stops it on disable or partial-enable failure. Routes snapshots into `_renderPill()` (a `touch` render argument), the auto-hide pin and peek suppression. |
| `extension/schemas/…gschema.xml` | New keys (below). |
| `extension/preferences/security-key-prefs.js` | Preferences group (below). |
| `extension/stylesheet.css` | `ubuntu-island-pill-touch*` classes using the theme tokens. If it needs a new derived token, add it in `services/themes.js` and regenerate with `node scripts/generate/theme-css.mjs`; never hand-edit the generated block. |
| `extension/assets/notch/security-key-symbolic.svg` | Premade glyph. |

### Connection lifecycle (no polling)

- Read the socket path as `GLib.get_user_runtime_dir()` +
  `/yubikey-touch-detector.socket`. Let the constructor take the path, so tests
  and the preview can point it at a fake detector.
- Connect asynchronously with a finite timeout (about 2 s through a cancellable
  timeout, as in `AgentsService.send`).
- Connected: read until EOF. On EOF, error or cancel, clear every active reason
  (so a crashed detector never leaves the prompt up) and emit `connected: false`.
- Disconnected: watch only the socket path with
  `Gio.File.monitor_file(…, Gio.FileMonitorFlags.NONE, cancellable)`, and
  reconnect on `CREATED`/`CHANGED`, coalesced through one idle. This covers
  the service starting or restarting without a timer. With the `.socket` unit the
  file stays put and connecting starts the service, so a monitor event plus one
  bounded retry is enough. No backoff loop.
- Safety cap per request: if a reason stays active for more than about 90 s with
  no frame, hide the prompt (one cancellable timeout, re-armed on each frame).
  gpg and FIDO touches usually time out at 15–30 s; this only protects against a
  lost `*_0`.
- Disable: cancel the cancellable, close the connection, cancel the monitor,
  remove the linger and cap timeouts, unpin auto-hide, clear the takeover. Test
  repeated enable/disable.

### D-Bus (optional, Phase 3)

When the detector owns `com.github.maximbaz.YubikeyTouchDetector`, watch it with
`Gio.bus_watch_name` (event-driven) and read details from a property-backed
`Gio.DBusProxy`. Keep the socket as the source of state, so the island works
without `--dbus`, and use D-Bus only for the extra text.

## Settings and preferences

Schema keys:

- `enable-security-key` (b, default `false`): opt-in module. Prefer applying it
  live like Calendar (start/stop the service on change), since it owns no polling.
- `security-key-details` (b, default `true`): show request details when the
  detector provides them (Phase 3). Off shows only the reason fallback.
- `pill-show-security-key` is not needed: the prompt is the feature.

Preferences: a "Security key" group, either on the Notch page in `prefs.js`
after the event group, or as its own page if it grows. Rows:

1. "Show touch prompts in the notch" switch bound to `enable-security-key`.
2. Connection status: "Connected to yubikey-touch-detector", "Detector not
   running" or "Socket turned off". Check it from the preferences process with
   an async connect to the socket.
3. Setup hint with copyable commands, no automatic changes:
   `systemctl --user enable --now yubikey-touch-detector.socket`, and a
   suggestion to set `YUBIKEY_TOUCH_DETECTOR_POPUP=false` in the detector's
   `service.conf` to avoid a duplicate dialog.
4. "Show what the touch is for" switch bound to `security-key-details`
   (disabled with an explanation until Phase 3 data exists).

Preview sample data: add a simulated touch to `tests/fixtures/preview-data.js`
so `make preview` can show the takeover (for example a waiting GPG request in
`--defaults` mode, or one triggered from the preview's sample controls).

## Privacy, security, performance

- Details can contain host names, IPs, user names and app names. Never log them,
  never write them to disk, never put them in settings. Keep them in memory only
  while a request is waiting, and drop them on `*_0`.
- Read frames only. Never write to the detector socket. Reject frames longer than
  the protocol allows: keep at most one partial 5-byte frame buffered, and drop
  the connection on garbage.
- The island hides on the lock screen and greeter (`Main.sessionMode` handler in
  `ui/island.js`). A pam-u2f unlock touch is therefore not shown there, which is
  correct for privacy. Document it.
- Fullscreen windows hide the notch (`trackFullscreen`), so a touch during
  fullscreen is not shown. Document it, and suggest the detector's `--notify` as a
  complementary fallback if that matters.
- No polling, no repaint loop while idle. The breathing transition only runs
  during a waiting request while the takeover is visible. If it is ever shown
  over the open card with the backdrop active, call `invalidateBackdrop()` per
  AGENTS.md (background blur reads back the framebuffer).

## Tests and verification

Unit (Node, `make check` discovers them):

- `tests/security-key.test.mjs`: frame parsing (valid, unknown, split across
  reads, garbage), reason reduction with overlapping reasons, linger cancel on a
  quick re-request, dismiss scope (only until all reasons stop), the safety cap,
  and the fallback and accessible text.
- `tests/island.test.mjs` / a pill harness: a takeover changes the minimum width
  and glides; motion off snaps; leaving restores the previous width; peeks are
  suppressed while waiting.

Native (nested GNOME Shell, headless):

- Add `--check-security-key` to `tests/preview.py` with a fixture in
  `tests/fixtures/`. The preview already isolates `XDG_RUNTIME_DIR`, so the
  fixture can run a fake detector socket there that writes `GPG_1`, `U2F_1`,
  `GPG_0`, `U2F_0` with timed gaps. Check:
  - the frame-by-frame glide (reuse the `checkGlide` approach in
    `tests/fixtures/motion-check.js`: centred, monotonic, no reflow);
  - the breathing transition runs only while waiting and stops under reduced
    motion and power saver (stub `quickSettings._powerProfiles`, as the existing
    fixtures do);
  - detector restart: close the socket mid-request and confirm the prompt clears;
    recreate it and confirm reconnection without a timer;
  - auto-hide pin and unpin, peek suppression, Escape dismiss, disable cleanup;
  - narrow and default card widths, 100%/200% scale, enlarged text, and that
    long details ellipsize instead of overflowing.
- Run `make smoke`, `--check-motion`, `node --test tests/install.test.mjs`, and
  check that `make build` puts the new files in the ZIP.

Hardware acceptance (manual, not provable by automation): a real YubiKey with
`ykman openpgp keys set-touch sig on`, then `git commit -S`, `ssh` through
gpg-agent, a WebAuthn login, and `sudo` with pam-u2f. Record what was actually
tested.

## Phases

1. **Notch takeover from the socket.** Model, service, pill takeover, enter/
   waiting/leave motion, auto-hide pin, peek suppression, settings and
   preferences, the preview sample, and unit and native tests. Ships on its own.
2. **Compact detail view and dismiss.** Click opens a Quick Ask-sized detail
   surface. Escape, middle-click and button dismiss. The open-island chip
   (after the user confirms that choice).
3. **Details (needs an upstream change in yubikey-touch-detector).** In that repo,
   add read-only D-Bus properties, for example `Details` (s) and `Reasons` (s).
   They are set from the same `touchDetails()` text the popup uses, before the
   state property flips to 1, and cleared on 0. Keep the 5-byte socket protocol
   unchanged for existing clients. Then the island watches the name and shows the
   details behind the `security-key-details` switch. This is separate work with
   its own branch and PR in that repository.

## Out of scope

- Talking to the key directly (hidraw, pcsc, ykman), or cancelling or answering
  requests.
- Editing the detector's configuration or systemd units from the extension.
- Claiming success or failure: the protocol cannot tell. If upstream ever adds a
  result, a short accent "pop" (scale 1.0 → 1.07 → 1.0, ease-out back) could
  confirm it then.
- Fingerprint/Touch ID (fprintd). The same takeover could serve it later, but
  that is a separate feature.

## Open decisions for the user

1. What to show when the island is open as a touch starts: chip in the tab bar
   (recommended), or nothing until it collapses.
2. Whether `enable-security-key` applies live (recommended) or, like most
   modules, after a disable/enable cycle.
3. Wording: "Touch your key" (recommended, short) or "Touch your YubiKey".
