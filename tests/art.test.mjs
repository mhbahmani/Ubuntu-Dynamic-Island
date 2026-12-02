import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {fadedArtwork, roundedCover} from '../extension/services/artwork-model.js';

// Evaluate the real service classes with GI boundaries replaced by fakes.
// No Shell session, D-Bus changes, or developer-machine hardware is required.
function service(file, name, dependencies) {
    const source = readFileSync(new URL(`../extension/services/${file}.js`, import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    return vm.runInNewContext(`${source}\n${name}`, {...dependencies, console});
}

test('artwork rejects an oversized streamed response before caching or decoding', () => {
    let closed = false;
    let result = 'pending';
    const Request = service('art', 'ArtworkRequest', {GLib: {PRIORITY_DEFAULT_IDLE: 0}});
    const request = new Request();
    request._cancellable = {is_cancelled: () => false};
    request._storeCache = () => assert.fail('oversized response must not enter the cache');
    request._pixbufFromStream = () => assert.fail('oversized response must not decode');
    const stream = {
        read_bytes_async: (size, priority, cancel, callback) => callback(stream, {}),
        read_bytes_finish: () => ({get_size: () => 2 * 1024 * 1024 + 1}),
        close_async: (priority, cancel, callback) => { closed = true; callback(stream, {}); },
        close_finish() {},
    };
    request._readBounded(stream, 'https://example.com/art.png', 64, value => { result = value; });
    assert.equal(closed, true);
    assert.equal(result, null);
});

test('cancelled artwork cannot update the current cover', () => {
    const pending = [];
    const Loader = service('art', 'ArtLoader', {
        GLib: {PRIORITY_DEFAULT_IDLE: 0},
        Gio: {
            Cancellable: class {
                cancel() { this.cancelled = true; }
                is_cancelled() { return Boolean(this.cancelled); }
            },
            FileQueryInfoFlags: {NONE: 0},
            File: {new_for_uri: () => ({
                query_info_async(attributes, flags, priority, cancellable, callback) {
                    pending.push(() => callback({query_info_finish() { throw new Error('old request'); }}, {}));
                },
            })},
        },
    });
    const loader = new Loader();
    let result = 'pending';
    loader.load('file:///old.png', 64, value => { result = value; });
    loader.cancel();
    result = 'unchanged';
    pending[0]();
    assert.equal(result, 'unchanged');
});

test('weather sky layers retain their rectangular pixels while media covers stay square', () => {
    const width = 16, height = 12, stride = width * 4;
    const pixels = new Uint8Array(stride * height).fill(255);
    const pixbuf = {
        get_width: () => width, get_height: () => height,
        get_pixels: () => pixels, get_rowstride: () => stride,
        get_n_channels: () => 4, get_has_alpha: () => true,
    };
    const Request = service('art', 'ArtworkRequest', {
        roundedCover, fadedArtwork, Cogl: {PixelFormat: {RGBA_8888: 'rgba'}},
        St: {ImageContent: {new_with_preferred_size: (w, h) => ({
            width: w, height: h,
            set_data(data, format, width, height, rowstride) {
                Object.assign(this, {data, format, width, height, rowstride});
            },
        })}},
    });
    const atlas = new Request(false)._toContent(pixbuf);
    assert.equal(atlas.width, width);
    assert.equal(atlas.height, height);
    assert.equal(atlas.rowstride, stride);
    assert.equal(atlas.data, pixels, 'No crop, corner masking or pixel copy for atlases');
    const cover = new Request()._toContent(pixbuf);
    assert.equal(cover.width, height);
    assert.equal(cover.height, height);
    assert.ok(cover.data[3] < 255, 'Album covers retain rounded corners');
    assert.notEqual(cover.data, pixels);
    assert.equal(cover._islandFade.width, height, 'The side-fade copy is a square crop');
    assert.equal(atlas._islandFade, undefined, 'Atlases never get a side-fade copy');
});

test('side-fade artwork fades in from the left, eases toward the bottom and rounds its corner', () => {
    const side = 100, pixels = new Uint8Array(side * side * 3).fill(200);
    const {data} = fadedArtwork(pixels, side, side, side * 3, 3);
    const alpha = (x, y) => data[(y * side + x) * 4 + 3];
    assert.equal(alpha(0, 10), 0, 'Left edge is transparent');
    assert.equal(alpha(90, 10), 255, 'Right side is opaque');
    assert.ok(alpha(40, 10) > 0 && alpha(40, 10) < 255, 'Middle is partially faded');
    assert.ok(alpha(90, 97) < alpha(90, 10) * 0.6 && alpha(90, 97) > 0, 'Bottom eases off toward the controls');
    assert.equal(alpha(side - 1, side - 1), 0, 'Bottom-right corner follows the card radius');
    assert.equal(data[(10 * side + 90) * 4], Math.round(200 * 0.82), 'Colour is darkened for text over it');
});
