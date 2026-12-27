import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_MAP_SIZE, bakeRouteMap, routeMapCacheKey, routeMapPoints, routeMapView, tintGains} from '../extension/services/route-map-model.js';

const work = {latitude: 35.7219, longitude: 51.3347};
const home = {latitude: 35.7796, longitude: 51.4180};
const airport = {latitude: 35.4161, longitude: 51.1522};
const narrow = {width: 380, height: 208};

test('the route map frames both points in the right-hand part, clear of the text', () => {
    for (const size of [DEFAULT_MAP_SIZE, narrow])
        for (const [a, b] of [[work, home], [home, airport], [work, work]]) {
            const view = routeMapView([a, b], size);
            for (const pin of view.pins) {
                assert.ok(pin.x >= 0.57 && pin.x <= 0.94, `pin x ${pin.x} outside the map's free side`);
                assert.ok(pin.y >= 0.12 && pin.y <= 0.71, `pin y ${pin.y} outside the frame`);
            }
            assert.ok(view.level <= 16 && view.level >= 3 && view.zoom === Math.ceil(view.level - 1e-9));
            // The zoom is as close as the frame allows: one pin reaches its edge.
            if (a !== b) assert.ok(view.pins.some(pin => Math.min(Math.abs(pin.x - 0.58), Math.abs(pin.x - 0.93),
                Math.abs(pin.y - 0.13), Math.abs(pin.y - 0.7)) < 0.01), 'Zoom does not fill the frame');
        }
    assert.ok(routeMapView([work, home]).zoom > routeMapView([home, airport]).zoom, 'Longer trips zoom out');
});

test('the map is drawn from the next zoom level at up to twice the page size, with tiles covering it', () => {
    for (const size of [DEFAULT_MAP_SIZE, narrow, {width: 560, height: 260}]) {
        const view = routeMapView([work, home], size);
        const ratio = 2 ** (view.zoom - view.level);
        assert.ok(ratio >= 1 && ratio < 2, `Tile scale ${ratio}`);
        assert.ok(Math.abs(view.width - size.width * ratio) <= 1 && Math.abs(view.height - size.height * ratio) <= 1,
            'Image does not follow the page shape');
        assert.ok(view.tiles.length <= (Math.ceil(view.width / 256) + 1) * (Math.ceil(view.height / 256) + 1));
        for (const tile of view.tiles) {
            assert.match(tile.key, new RegExp(`^${view.zoom}/\\d+/\\d+$`));
            assert.ok(tile.x > -256 && tile.x < view.width && tile.y > -256 && tile.y < view.height, 'Tile outside the map');
        }
        for (const [x, y] of [[0, 0], [view.width - 1, view.height - 1], [view.width >> 1, view.height >> 1]])
            assert.ok(view.tiles.some(t => x >= t.x && x < t.x + 256 && y >= t.y && y < t.y + 256), `uncovered ${x},${y}`);
    }
    // Trips zoom in as far as they fit: a 7.5 km trip reaches level 11.7.
    const shortTrip = routeMapView([{latitude: 35.745, longitude: 51.42}, {latitude: 35.705, longitude: 51.37}], DEFAULT_MAP_SIZE);
    assert.ok(shortTrip.level > 11.6 && shortTrip.zoom === 12, `Short trip zoom ${shortTrip.level}`);
    assert.equal(routeMapView([], DEFAULT_MAP_SIZE), null);
    assert.equal(routeMapView([{latitude: NaN, longitude: 1}], DEFAULT_MAP_SIZE), null);
    assert.ok(routeMapView([work], {width: 99999, height: 99999}).width <= 1200, 'Huge pages are capped');
});

test('routes from the current location only show the destination', () => {
    assert.deepEqual(routeMapPoints({originMode: 'fixed', origin: work, destination: home}), [work, home]);
    assert.deepEqual(routeMapPoints({originMode: 'current', origin: work, destination: home}), [home]);
    assert.deepEqual(routeMapPoints({originMode: 'fixed', destination: home}), [home]);
    assert.deepEqual(routeMapPoints(null), []);
    const single = routeMapView(routeMapPoints({originMode: 'current', destination: home}), DEFAULT_MAP_SIZE);
    assert.equal(single.pins.length, 1);
});

test('the baked map is dark, faint under the text, eases toward the bottom and rounds both corners', () => {
    const view = {width: 100, height: 80, radius: 8};
    const pixels = new Uint8Array(256 * 256 * 3);
    for (let i = 0; i < pixels.length; i += 3) pixels.set([242, 239, 233], i); // OSM land
    for (let x = 0; x < 256; x++) pixels.set([255, 255, 255], (40 * 256 + x) * 3); // a road
    const data = bakeRouteMap(view, [{x: 0, y: 0, width: 256, height: 256, stride: 256 * 3, channels: 3, pixels}]);
    const at = (x, y) => data.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4);
    assert.ok(at(90, 20)[0] < 120, 'Light tiles become dark');
    assert.ok(at(90, 40)[0] > at(90, 20)[0], 'Roads stay lighter than land');
    assert.ok(at(5, 20)[3] > 20 && at(5, 20)[3] < 60, 'The map stays faint under the text');
    assert.equal(at(90, 20)[3], 255, 'Right side is opaque');
    assert.ok(at(90, 78)[3] < 220 && at(90, 78)[3] > 0, 'Bottom eases off toward the controls');
    assert.equal(at(99, 79)[3], 0, 'Bottom-right corner follows the card radius');
    assert.equal(at(0, 79)[3], 0, 'Bottom-left corner follows the card radius');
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
    const trip = routeMapView([work, home], DEFAULT_MAP_SIZE), flight = routeMapView([home, airport], DEFAULT_MAP_SIZE);
    assert.notEqual(routeMapCacheKey(trip, null), routeMapCacheKey(flight, null), 'Routes share a cached image');
    assert.notEqual(routeMapCacheKey(trip, [9, 25, 52]), routeMapCacheKey(trip, [24, 26, 32]), 'Themes share a cached image');
    assert.notEqual(routeMapCacheKey(trip, null), routeMapCacheKey(routeMapView([work, home], narrow), null), 'Page sizes share a cached image');
    assert.equal(routeMapCacheKey(trip, null), routeMapCacheKey(routeMapView([work, home], DEFAULT_MAP_SIZE), null), 'Same route is not reused');
});
