import test from 'node:test';
import assert from 'node:assert/strict';
import {MAP_SIZE, bakeRouteMap, routeMapCacheKey, routeMapPoints, routeMapView, tintGains} from '../extension/services/route-map-model.js';

const work = {latitude: 35.7219, longitude: 51.3347};
const home = {latitude: 35.7796, longitude: 51.4180};
const airport = {latitude: 35.4161, longitude: 51.1522};

test('the route map frames both points in the visible right-hand part', () => {
    for (const [a, b] of [[work, home], [home, airport], [work, work]]) {
        const view = routeMapView([a, b], 1);
        for (const pin of view.pins) {
            assert.ok(pin.x >= 0.51 && pin.x <= 0.91, `pin x ${pin.x} outside the faded-in side`);
            assert.ok(pin.y >= 0.19 && pin.y <= 0.77, `pin y ${pin.y} outside the frame`);
        }
        assert.ok(view.zoom <= 16 && view.zoom >= 3);
    }
    assert.ok(routeMapView([work, home]).zoom > routeMapView([home, airport]).zoom, 'Longer trips zoom out');
});

test('only tiles covering the map are requested, deeper at HiDPI', () => {
    for (const scale of [1, 2]) {
        const view = routeMapView([work, home], scale);
        assert.equal(view.width, MAP_SIZE.width * scale);
        assert.equal(view.height, MAP_SIZE.height * scale);
        assert.ok(view.tiles.length <= (Math.ceil(view.width / 256) + 1) * (Math.ceil(view.height / 256) + 1));
        for (const tile of view.tiles) {
            assert.match(tile.key, /^\d+\/\d+\/\d+$/);
            assert.ok(tile.x > -256 && tile.x < view.width && tile.y > -256 && tile.y < view.height, 'Tile outside the map');
        }
        // Tiles cover every pixel.
        for (const [x, y] of [[0, 0], [view.width - 1, view.height - 1], [view.width >> 1, view.height >> 1]])
            assert.ok(view.tiles.some(t => x >= t.x && x < t.x + 256 && y >= t.y && y < t.y + 256), `uncovered ${x},${y}`);
    }
    assert.equal(routeMapView([work, home], 2).zoom, routeMapView([work, home], 1).zoom + 1, 'HiDPI uses one zoom deeper');
    assert.equal(routeMapView([], 1), null);
    assert.equal(routeMapView([{latitude: NaN, longitude: 1}], 1), null);
});

test('routes from the current location only show the destination', () => {
    assert.deepEqual(routeMapPoints({originMode: 'fixed', origin: work, destination: home}), [work, home]);
    assert.deepEqual(routeMapPoints({originMode: 'current', origin: work, destination: home}), [home]);
    assert.deepEqual(routeMapPoints({originMode: 'fixed', destination: home}), [home]);
    assert.deepEqual(routeMapPoints(null), []);
    const single = routeMapView(routeMapPoints({originMode: 'current', destination: home}), 1);
    assert.equal(single.pins.length, 1);
});

test('the baked map is dark, fades in from the left, eases toward the bottom and rounds its corner', () => {
    const view = {width: 100, height: 80, radius: 8};
    const pixels = new Uint8Array(256 * 256 * 3);
    for (let i = 0; i < pixels.length; i += 3) pixels.set([242, 239, 233], i); // OSM land
    for (let x = 0; x < 256; x++) pixels.set([255, 255, 255], (40 * 256 + x) * 3); // a road
    const data = bakeRouteMap(view, [{x: 0, y: 0, width: 256, height: 256, stride: 256 * 3, channels: 3, pixels}]);
    const at = (x, y) => data.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4);
    assert.ok(at(90, 20)[0] < 120, 'Light tiles become dark');
    assert.ok(at(90, 40)[0] > at(90, 20)[0], 'Roads stay lighter than land');
    assert.equal(at(0, 20)[3], 0, 'Left edge is transparent');
    assert.equal(at(90, 20)[3], 255, 'Right side is opaque');
    assert.ok(at(90, 78)[3] < 200 && at(90, 78)[3] > 0, 'Bottom eases off toward the controls');
    assert.equal(at(99, 79)[3], 0, 'Bottom-right corner follows the card radius');
    const empty = bakeRouteMap(view, []);
    assert.equal(empty[(20 * 100 + 90) * 4 + 3], 255, 'Missing tiles still get the base colour');
});

test('the map leans toward the theme tint and each route and tint gets its own cached image', () => {
    assert.deepEqual(tintGains(null), [1, 1, 1]);
    const ocean = tintGains([9, 25, 52]);
    assert.ok(ocean[2] > 1 && ocean[0] < 1, 'Ocean tint makes the map bluer');
    const view = {width: 20, height: 20, radius: 0};
    const pixels = new Uint8Array(256 * 256 * 3).fill(240);
    const tile = {x: 0, y: 0, width: 256, height: 256, stride: 256 * 3, channels: 3, pixels};
    const grey = bakeRouteMap(view, [tile]), blue = bakeRouteMap(view, [tile], [9, 25, 52]);
    const at = (data, i) => data[(10 * 20 + 18) * 4 + i];
    assert.equal(at(grey, 0), at(grey, 2), 'Untinted map stays neutral');
    assert.ok(at(blue, 2) > at(blue, 0), 'Tinted map follows the theme');
    const trip = routeMapView([work, home], 1), flight = routeMapView([home, airport], 1);
    assert.notEqual(routeMapCacheKey(trip, null), routeMapCacheKey(flight, null), 'Routes share a cached image');
    assert.notEqual(routeMapCacheKey(trip, [9, 25, 52]), routeMapCacheKey(trip, [24, 26, 32]), 'Themes share a cached image');
    assert.notEqual(routeMapCacheKey(trip, null), routeMapCacheKey(routeMapView([work, home], 2), null), 'Scales share a cached image');
    assert.equal(routeMapCacheKey(trip, null), routeMapCacheKey(routeMapView([work, home], 1), null), 'Same route is not reused');
});
