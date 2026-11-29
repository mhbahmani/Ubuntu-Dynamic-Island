import test from 'node:test';
import assert from 'node:assert/strict';
import {crossfade, glideCurve, itemFrame, notchExtent, notchSlots, SHRUNK_SCALE} from '../extension/services/notch-motion.js';

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} ≠ ${expected}`);

test('glide curve starts and ends gently and is symmetric', () => {
    assert.equal(glideCurve(0), 0);
    assert.equal(glideCurve(1), 1);
    close(glideCurve(0.5), 0.5, 'midpoint');
    assert.ok(glideCurve(0.05) < 0.001, 'no sudden start');
    assert.ok(1 - glideCurve(0.95) < 0.001, 'no sudden stop');
    for (const t of [0.1, 0.3, 0.45]) close(glideCurve(t) + glideCurve(1 - t), 1, `symmetry at ${t}`);
});

test('entering items fade in just behind their space opening with the surface', () => {
    const hidden = {presence: 0, opacity: 0, scale: SHRUNK_SCALE};
    const start = itemFrame(hidden, 1, 0);
    assert.deepEqual(start, hidden);
    const early = itemFrame(hidden, 1, 0.15);
    close(early.presence, glideCurve(0.15), 'presence follows the surface curve');
    assert.equal(early.opacity, 0, 'still clear while its neighbours start to make room');
    const half = itemFrame(hidden, 1, 0.5);
    assert.ok(half.opacity > 0 && half.opacity < half.presence, 'the fade trails the opening');
    const late = itemFrame(hidden, 1, 0.8);
    assert.ok(late.opacity > 0.5 && late.opacity < 1);
    assert.ok(late.scale > SHRUNK_SCALE && late.scale < 1);
    assert.deepEqual(itemFrame(hidden, 1, 1), {presence: 1, opacity: 1, scale: 1});
    assert.deepEqual(itemFrame(hidden, 1, 2), {presence: 1, opacity: 1, scale: 1}, 'clamped');
});

test('leaving items fade out while the gap closes, not before it', () => {
    const shown = {presence: 1, opacity: 1, scale: 1};
    const mid = itemFrame(shown, 0, 0.45);
    assert.ok(mid.opacity > 0.4, 'still visible while the gap is mostly open');
    assert.ok(mid.opacity < mid.presence, 'the fade leads the closing gap');
    const late = itemFrame(shown, 0, 0.8);
    assert.ok(late.opacity > 0 && late.presence > 0, 'fading until the gap has nearly closed');
    assert.equal(itemFrame(shown, 0, 0.85).opacity, 0);
    assert.deepEqual(itemFrame(shown, 0, 1), {presence: 0, opacity: 0, scale: SHRUNK_SCALE});
});

test('in-place text changes cross-fade with the new text slightly ahead', () => {
    const start = {ghost: 1, label: 0};
    assert.deepEqual(crossfade(start, 0), {ghost: 1, label: 0});
    const early = crossfade(start, 0.3);
    assert.ok(early.label > 0.4 && early.ghost > early.label, 'old text holds while the new one arrives');
    assert.ok(1 - (1 - early.ghost) * (1 - early.label) > 0.8, 'shared characters stay nearly solid');
    assert.deepEqual(crossfade(start, 0.7), {ghost: 0, label: 1});
    const resumed = crossfade(early, 0);
    assert.deepEqual(resumed, early, 'an interrupted change resumes without a jump');
});

test('a reversal continues from the current frame without a jump', () => {
    const shown = {presence: 1, opacity: 1, scale: 1};
    const leaving = itemFrame(shown, 0, 0.3);
    const returning = itemFrame(leaving, 1, 0);
    assert.deepEqual(returning, leaving);
    assert.deepEqual(itemFrame(leaving, 1, 1), shown);
    assert.equal(itemFrame(shown, 1, 0.1).opacity, 1, 'an opaque item stays opaque');
});

test('presence scales an item and its spacing in the row width', () => {
    const row = presence => [{width: 20, presence: 1}, {width: 100, presence}, {width: 40, presence: 1}];
    assert.equal(notchExtent(row(1), 12), 184);
    assert.equal(notchExtent(row(0), 12), 60, 'a hidden middle item takes no space or gap');
    assert.equal(notchExtent(row(0.5), 12), 122, 'linear in presence');
    assert.equal(notchExtent([{width: 30, presence: 0.5}, {width: 40, presence: 1}], 12), 61, 'edge item gap');
    assert.equal(notchExtent([], 12), 0);
});

test('slots keep natural widths, share spare width by presence and centre overflow', () => {
    const row = [{width: 20, presence: 1}, {width: 40, presence: 1}];
    const xs = (...args) => notchSlots(...args).map(place => place.x);
    assert.deepEqual(xs(row, 72, 12), [0, 32], 'packed when exact');
    assert.deepEqual(xs(row, 92, 12), [5, 47], 'spare width shared evenly');
    assert.deepEqual(xs(row, 52, 12), [-10, 22], 'overflow stays centred');
    assert.deepEqual(xs(row, 72, 12, true), [52, 0], 'mirrored for right-to-left');
    const entering = [{width: 20, presence: 1}, {width: 100, presence: 0}, {width: 40, presence: 1}];
    const [left, middle, right] = notchSlots(entering, 60, 12);
    assert.deepEqual([left.x, right.x], [0, 20], 'an item at zero presence takes no space or spacing');
    assert.equal(middle.x, -30, 'it stays centred between its neighbours');
    assert.deepEqual([middle.start, middle.size], [20, 0], 'and shows nothing yet');
});

test('items show only their share of the row while entering or leaving', () => {
    const [, half] = notchSlots([{width: 20, presence: 1}, {width: 100, presence: 0.5}], 82, 12);
    assert.equal(half.size, 50, 'half its width at half presence');
    assert.equal(half.start, half.x + 25, 'clipped evenly around its centre');
    const [, spare] = notchSlots([{width: 20, presence: 1}, {width: 40, presence: 1}], 92, 12);
    assert.deepEqual([spare.start, spare.size], [spare.x, 40], 'a settled item is unclipped');
});

test('a span glides an item in place with its leading edge fixed', () => {
    // "0" growing to "0 · ✓3": the item already measures 60 but is 30 into its glide.
    const growing = [{width: 20, presence: 1}, {width: 60, presence: 1, span: 30}, {width: 20, presence: 1}];
    assert.equal(notchExtent(growing, 12), 94, 'the row follows the span');
    const [, item, after] = notchSlots(growing, 94, 12);
    assert.deepEqual([item.x, item.start, item.size], [32, 32, 30], 'new content starts at the region and is clipped at its trailing edge');
    assert.equal(after.x, 74, 'the neighbour sits after the span, not the new width');
    const [, mirrored] = notchSlots(growing, 94, 12, true);
    assert.equal(mirrored.x + 60, mirrored.start + mirrored.size, 'right-to-left keeps the right edge fixed');
    // At the end of the glide a span equal to the width places like a settled item.
    const done = notchSlots([{width: 20, presence: 1}, {width: 60, presence: 1, span: 60}], 120, 12);
    const settled = notchSlots([{width: 20, presence: 1}, {width: 60, presence: 1}], 120, 12);
    assert.deepEqual(done, settled, 'no jump when the glide ends with spare width');
});
