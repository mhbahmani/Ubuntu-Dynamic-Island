// Collapsed notch item motion. Entering items fade in while their neighbours
// make room; leaving items fade out while the gap closes, clipped to their
// shrinking share of the row so they never overlap a neighbour. Items that
// change in place glide their width and cross-fade from a ghost of the old
// text. ui/pill.js drives these from one frame-clock timeline per glide;
// ui/notch-layout.js places items.

export const SHRUNK_SCALE = 0.85;

export const glideCurve = t => t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
const unit = t => Math.max(0, Math.min(1, t));

// An item's presence, opacity (0–1) and scale at fraction `t` of a glide that
// started from `from`. Presence follows the surface's curve; the fade trails
// it slightly when entering and leads it slightly when leaving, so a leaving
// item stays visible until its gap has nearly closed.
export function itemFrame(from, to, t) {
    t = unit(t);
    const entering = to === 1;
    const fade = entering
        ? (from.opacity >= 1 ? 1 : glideCurve(unit((t - 0.15) / 0.85)))
        : glideCurve(unit(t / 0.85));
    return {
        presence: from.presence + (to - from.presence) * glideCurve(t),
        opacity: from.opacity + ((entering ? 1 : 0) - from.opacity) * fade,
        scale: from.scale + ((entering ? 1 : SHRUNK_SCALE) - from.scale) * fade,
    };
}

// Opacities (0–1) of a ghost of the old text and of the new text at fraction
// `t` of an in-place change that started from `from`. The new text arrives a
// little ahead of the old one leaving, so shared characters stay solid.
export function crossfade(from, t) {
    t = unit(t);
    return {
        ghost: from.ghost * (1 - glideCurve(unit((t - 0.1) / 0.6))),
        label: from.label + (1 - from.label) * glideCurve(unit(t / 0.6)),
    };
}

const gap = (items, i, spacing) => i > 0 ? spacing * Math.min(items[i].presence, items[i - 1].presence) : 0;

const span = item => item.span ?? item.width;

// Row width of `items` ({width, presence, span?}): presence scales each item's
// share and the spacing beside it. `span` is the width an item is gliding
// through while its content changes in place; it defaults to `width`.
export function notchExtent(items, spacing) {
    return items.reduce((sum, item, i) => sum + item.presence * span(item) + gap(items, i, spacing), 0);
}

// Placement of `items` in a row `available` wide: `x` is the item's left
// edge at its natural width, so labels never reflow, and `start`/`size` the
// region it may show (clip the item to it). Spare width is shared by
// presence, and an overflowing row stays centred for the surface to clip.
// An item with a `span` keeps its leading edge at the region's, so the old
// and new content share an origin while the trailing edge moves.
export function notchSlots(items, available, spacing, rtl = false) {
    const spare = available - notchExtent(items, spacing);
    const weight = items.reduce((sum, item) => sum + item.presence, 0);
    let cursor = spare > 0 ? 0 : spare / 2;
    return items.map((item, i) => {
        cursor += gap(items, i, spacing);
        const size = item.presence * span(item);
        const slot = size + (spare > 0 && weight > 0 ? spare * item.presence / weight : 0);
        const start = cursor + (slot - size) / 2;
        const x = item.span != null ? start : cursor + (slot - item.width) / 2;
        cursor += slot;
        return rtl ? {x: available - x - item.width, start: available - start - size, size} : {x, start, size};
    });
}
