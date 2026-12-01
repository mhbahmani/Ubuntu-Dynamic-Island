import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {CLOUD_SIZE, PRECIP, SKY_COLORS, CALM_WIND, skyAssets, skyLayout, skyWind, seededRandom, cloudPose, precipPose, rollEvent, eventPose,
    subtleEvent, eventDelay} from '../extension/services/weather-sky.js';

const KINDS = ['sun', 'clouds', 'rain', 'snow', 'night', 'clouds-night', 'rain-night', 'snow-night'];
const manifest = JSON.parse(readFileSync(new URL('../extension/assets/weather/sky/manifest.json', import.meta.url)));
const sequence = values => { let i = 0; return () => values[i++ % values.length]; };
function seeded(seed) { // mulberry32
    return () => {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

test('every condition has a sky and only ships layers that exist and fit the loader', () => {
    for (const kind of KINDS) {
        assert.equal(SKY_COLORS[kind].length, 2);
        for (const name of skyAssets(kind)) {
            assert.ok(manifest.assets[name], `${kind} uses unknown layer ${name}`);
            const bytes = statSync(new URL(`../extension/assets/weather/sky/${name}.png`, import.meta.url)).size;
            assert.ok(bytes < 2 * 1024 * 1024, `${name} exceeds the artwork loader limit`);
        }
    }
    for (const name of Object.keys(manifest.assets).filter(name => name.startsWith('cloud-')))
        assert.deepEqual([manifest.assets[name].width, manifest.assets[name].height], [CLOUD_SIZE.width, CLOUD_SIZE.height]);
    for (const layers of Object.values(PRECIP)) for (const layer of layers) {
        assert.equal(manifest.assets[layer.asset].tile, true);
        assert.deepEqual([manifest.assets[layer.asset].width, manifest.assets[layer.asset].height], [layer.width, layer.height]);
    }
    // Night effects only where the sky is clear enough to see them.
    assert.deepEqual(KINDS.filter(kind => skyAssets(kind).includes('meteor')), ['night', 'clouds-night']);
    assert.ok(!skyAssets('sun').some(name => name.startsWith('cloud-dark')));
});

test('a place and day keep one arrangement; other places and days vary', () => {
    const same = () => skyLayout('clouds', seededRandom('35.69,51.39:2026-12-01|clouds'));
    assert.deepEqual(same(), same(), 'Reopening must not reshuffle the sky');
    const layouts = Array.from({length: 40}, (_, i) => skyLayout('clouds', seededRandom(`35.69,51.39:2026-12-${i + 1}|clouds`)));
    const signature = layout => layout.clouds.map(c => `${c.asset}:${c.flip}:${c.x.toFixed(2)}`).join('|');
    assert.ok(new Set(layouts.map(signature)).size > 30, 'Cloud arrangements barely change between days');
    for (const layout of layouts) {
        assert.ok(layout.clouds.length >= 2 && layout.clouds.length <= 3);
        assert.equal(new Set(layout.clouds.map(c => c.asset)).size, layout.clouds.length, 'A layout repeats one cloud shape');
        for (const cloud of layout.clouds) {
            assert.match(cloud.asset, /^cloud-light-[1-4]$/);
            assert.ok(cloud.x >= 0 && cloud.x < 1 && cloud.opacity > 0 && cloud.opacity <= 1);
        }
    }
    assert.ok(skyLayout('rain-night', seeded(7)).clouds.every(c => c.asset.startsWith('cloud-night-')));
    assert.equal(skyLayout('night', seeded(3)).clouds.length, 0);
    assert.equal(skyLayout('night', seeded(3)).events, true);
    assert.equal(skyLayout('rain', seeded(3)).events, false);
});

test('clouds drift and rain slants with the reported wind, never at random', () => {
    // Wind "from" the west blows east: clouds move right, rain leans right.
    const west = skyWind({windFrom: 270, wind: 30});
    const east = skyWind({windFrom: 90, wind: 30});
    assert.equal(west.direction, 1);
    assert.equal(east.direction, -1);
    for (let i = 0; i < 20; i++) {
        const rain = skyLayout('rain', seeded(i), west);
        assert.equal(rain.wind, 1);
        assert.ok(rain.precip.angle < 0, 'Rain must lean the same way every time for the same wind');
        assert.ok(skyLayout('rain', seeded(i), east).precip.angle > 0);
    }
    assert.ok(skyWind({windFrom: 270, wind: 40}).slant > skyWind({windFrom: 270, wind: 5}).slant);
    assert.ok(skyWind({windFrom: 270, wind: 40}).drift > skyWind({windFrom: 270, wind: 5}).drift);
    assert.ok(skyWind({windFrom: 0, wind: 40}).slant < skyWind({windFrom: 270, wind: 40}).slant, 'A north wind barely slants rain sideways');
    assert.deepEqual(skyWind({}), CALM_WIND, 'Missing wind data uses one fixed calm default');
    const calm = skyLayout('rain', seeded(1));
    assert.equal(calm.precip.angle, -CALM_WIND.slant);
});

test('clouds wrap around without jumping and precipitation tiles loop seamlessly', () => {
    const cloud = {x: .3, y: .1, scale: 1, speed: 6};
    const width = 440, span = width + CLOUD_SIZE.width + 40;
    for (const wind of [1, -1]) {
        let previous = cloudPose(cloud, 0, width, wind).x;
        for (let t = 1 / 12; t < span / cloud.speed * 2; t += 1 / 12) {
            const {x} = cloudPose(cloud, t, width, wind);
            assert.ok(x >= -CLOUD_SIZE.width && x < width + 40, `cloud outside its path at ${t}`);
            // Either a small step, or the wrap while fully off-screen.
            if (Math.abs(x - previous) > 1) assert.ok(Math.min(x, previous) <= -CLOUD_SIZE.width + 1 && Math.max(x, previous) >= width - 1);
            previous = x;
        }
    }
    const layer = PRECIP.rain[1];
    const precip = {phase: .25, sway: 6};
    const y = t => precipPose(layer, precip, t).y;
    assert.ok(y(0) <= 0 && y(0) > -layer.height);
    assert.ok(Math.abs(y(layer.height / layer.speed) - y(0)) < 1e-6, 'Tile does not loop after one period');
});

test('night events: glints, meteors on random paths, or nothing', () => {
    const counts = {none: 0, glint: 0, meteor: 0};
    const random = seeded(11);
    const paths = new Set();
    for (let i = 0; i < 300; i++) {
        const event = rollEvent(random, 10);
        counts[event.type]++;
        assert.ok(event.duration > 0 && event.duration <= 5);
        if (event.type === 'meteor') paths.add(`${event.direction}:${event.x.toFixed(2)}:${event.angle.toFixed(1)}`);
        if (event.type === 'glint') for (const point of event.points)
            assert.ok(point.x > 0 && point.x < 1 && point.y > 0 && point.y < .6);
    }
    assert.ok(counts.none > 40 && counts.glint > 60 && counts.meteor > 40, JSON.stringify(counts));
    assert.ok(paths.size > 40, 'Meteors keep the same path');
    const meteor = rollEvent(sequence([.1, .2, .5, .5, .5, .5]), 2, 'meteor');
    assert.equal(eventPose(meteor, 1.9), null);
    assert.equal(eventPose(meteor, 2 + meteor.duration + .01), null);
    const start = eventPose(meteor, 2.01), middle = eventPose(meteor, 2 + meteor.duration / 2);
    assert.ok(start.opacity < middle.opacity && middle.opacity === 1);
    assert.ok(Math.abs(middle.dx) > Math.abs(start.dx) && middle.dy > 0, 'Meteor should travel down its path');
    assert.equal(Math.sign(middle.dx), meteor.direction);
    const glint = rollEvent(sequence([.1, .5, .5, .5]), 0, 'glint');
    const peak = eventPose(glint, .8).points[0];
    assert.ok(peak.opacity > .99 && peak.scale > .99);
    assert.equal(eventPose(glint, .001).points[0].opacity < .01, true);
});

test('subtle motion gets at most one early event and live motion waits between events', () => {
    const random = seeded(5);
    let none = 0;
    for (let i = 0; i < 200; i++) {
        const event = subtleEvent(random);
        if (!event) { none++; continue; }
        assert.ok(event.type !== 'none' && event.start + event.duration <= 4, 'Subtle event outlasts its four seconds');
    }
    assert.ok(none > 40 && none < 110);
    for (let i = 0; i < 50; i++) {
        assert.ok(eventDelay(random, true) >= 1.5 && eventDelay(random, true) <= 5);
        assert.ok(eventDelay(random) >= 5 && eventDelay(random) <= 14);
    }
});
