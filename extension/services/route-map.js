import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import {MapTiles} from './map-tiles.js';
import {imageContent} from './art.js';
import {bakeRouteMap, routeMapCacheKey, routeMapView} from './route-map-model.js';

const CACHE_LIMIT = 24;            // baked images kept on disk
const CACHE_DAYS = 30;             // then rebuilt from fresh tiles
const MEMORY_LIMIT = 6;            // decoded images kept for quick route switches

// Promise wrapper for a Gio-style async call and its finish function.
const call = (start, finish) => new Promise((resolve, reject) =>
    start((source, result) => { try { resolve(finish(source, result)); } catch (e) { reject(e); } }));

// The Commute tab's map: tiles for the visible route only, fetched while the
// tab is on screen, composited and faded once per route (never per frame).
// Each baked image is kept on disk per route (and tint), so revisiting a route
// needs no tiles; images expire after CACHE_DAYS. Hiding the tab cancels
// outstanding work. Incomplete maps are not shown.
export class RouteMap {
    constructor(onMap) {
        this._onMap = onMap;
        this._tiles = null;
        this._generation = 0;
        this._key = null;
        this._map = null;
        this._cancellable = null;
        this._memory = new Map();
        this._dir = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_cache_dir(), 'ubuntu-island', 'commute-maps']));
    }

    // `size` is the page's logical size; the image is drawn at it and scaled
    // up by the display on HiDPI, keeping streets at their normal size.
    show(points, size, tint = null) {
        const view = routeMapView(points, size);
        const key = view ? routeMapCacheKey(view, tint) : '';
        if (key === this._key) return;
        this.cancel();
        this._key = key;
        this._map = null;
        if (!view) {
            this._onMap(null);
            return;
        }
        const remembered = this._memory.get(key);
        if (remembered) {
            this._remember(key, remembered);
            this._map = remembered;
            this._onMap(remembered);
            return;
        }
        this._onMap(null);
        const generation = this._generation;
        const cancellable = this._cancellable = new Gio.Cancellable();
        const file = this._fileFor(key);
        this._load(file, view, cancellable)
            .then(cached => cached ?? this._fetch(view, tint, file, cancellable))
            .then(image => {
                if (generation !== this._generation) return;
                this._cancellable = null;
                if (!image) {
                    this._key = null; // retry on the next visit rather than showing gaps
                    return;
                }
                const map = {content: imageContent(image.pixels, Cogl.PixelFormat.RGBA_8888, view.width, view.height, image.stride),
                    pins: view.pins};
                this._remember(key, map);
                this._map = map;
                this._onMap(map);
            })
            .catch(error => {
                if (generation === this._generation) this._key = null;
                if (!cancellable.is_cancelled()) console.warn(`[Ubuntu Island] Commute map: ${error.message}`);
            });
    }

    _remember(key, map) {
        this._memory.delete(key);
        this._memory.set(key, map);
        while (this._memory.size > MEMORY_LIMIT) this._memory.delete(this._memory.keys().next().value);
    }

    _fileFor(key) {
        const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, key, -1).slice(0, 32);
        return this._dir.get_child(`${name}.png`);
    }

    // A fresh cached image of exactly this view, or null.
    async _load(file, view, cancellable) {
        try {
            const info = await call(done => file.query_info_async('time::modified', Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT_IDLE, cancellable, done), (source, result) => source.query_info_finish(result));
            const age = Date.now() / 1000 - info.get_attribute_uint64('time::modified');
            if (age > CACHE_DAYS * 86400) return null;
            const stream = await call(done => file.read_async(GLib.PRIORITY_DEFAULT_IDLE, cancellable, done),
                (source, result) => source.read_finish(result));
            const pixbuf = await call(done => GdkPixbuf.Pixbuf.new_from_stream_async(stream, cancellable, done),
                (_source, result) => GdkPixbuf.Pixbuf.new_from_stream_finish(result));
            stream.close_async(GLib.PRIORITY_DEFAULT_IDLE, null, (source, result) => {
                try { source.close_finish(result); } catch { /* best effort */ }
            });
            if (pixbuf.get_width() !== view.width || pixbuf.get_height() !== view.height ||
                !pixbuf.get_has_alpha() || pixbuf.get_n_channels() !== 4) return null;
            return {pixels: pixbuf.get_pixels(), stride: pixbuf.get_rowstride()};
        } catch (error) {
            if (cancellable.is_cancelled()) throw error;
            return null; // missing or unreadable: rebuild it
        }
    }

    async _fetch(view, tint, file, cancellable) {
        this._tiles ??= new MapTiles({cacheName: 'commute-map', client: 'CommuteMap', maxSize: 16 * 1024 * 1024});
        const results = await Promise.allSettled(view.tiles.map(tile => this._tiles.get(tile.key, cancellable)));
        if (cancellable.is_cancelled()) throw new Error('Cancelled');
        if (results.some(result => result.status !== 'fulfilled' || !result.value)) return null;
        const tiles = results.map(({value}, i) => ({...view.tiles[i], pixels: value.get_pixels(),
            stride: value.get_rowstride(), channels: value.get_n_channels(),
            width: value.get_width(), height: value.get_height()}));
        const pixels = bakeRouteMap(view, tiles, tint);
        this._save(file, pixels, view.width, view.height);
        return {pixels, stride: view.width * 4};
    }

    // PNG-encoded off the main thread by GdkPixbuf; failures only cost a rebuild.
    _save(file, pixels, width, height) {
        GLib.mkdir_with_parents(this._dir.get_path(), 0o700);
        const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(pixels), GdkPixbuf.Colorspace.RGB, true, 8,
            width, height, width * 4);
        file.replace_async(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, GLib.PRIORITY_LOW, null, (source, result) => {
            let stream;
            try {
                stream = source.replace_finish(result);
            } catch (error) {
                console.warn(`[Ubuntu Island] Commute map cache: ${error.message}`);
                return;
            }
            pixbuf.save_to_streamv_async(stream, 'png', [], [], null, (_pixbuf, saved) => {
                try {
                    GdkPixbuf.Pixbuf.save_to_stream_finish(saved);
                } catch (error) {
                    console.warn(`[Ubuntu Island] Commute map cache: ${error.message}`);
                }
                stream.close_async(GLib.PRIORITY_LOW, null, (closing, closed) => {
                    try { closing.close_finish(closed); } catch { /* best effort */ }
                    this._prune();
                });
            });
        });
    }

    // Keep the newest CACHE_LIMIT images and drop expired ones.
    async _prune(keep = CACHE_LIMIT) {
        if (this._pruning) {
            this._pendingKeep = Math.min(this._pendingKeep ?? keep, keep);
            return;
        }
        this._pruning = true;
        try {
            const enumerator = await call(done => this._dir.enumerate_children_async('standard::name,time::modified',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, done), (source, result) => source.enumerate_children_finish(result));
            const entries = [];
            for (;;) {
                const infos = await call(done => enumerator.next_files_async(64, GLib.PRIORITY_LOW, null, done),
                    (source, result) => source.next_files_finish(result));
                if (!infos.length) break;
                for (const info of infos)
                    entries.push({name: info.get_name(), modified: info.get_attribute_uint64('time::modified')});
            }
            enumerator.close(null);
            entries.sort((a, b) => b.modified - a.modified);
            const now = Date.now() / 1000;
            for (const [index, entry] of entries.entries()) {
                if (index < keep && now - entry.modified <= CACHE_DAYS * 86400) continue;
                this._dir.get_child(entry.name).delete_async(GLib.PRIORITY_LOW, null, (source, result) => {
                    try { source.delete_finish(result); } catch { /* already gone */ }
                });
            }
        } catch {
            // No cache directory yet.
        } finally {
            this._pruning = false;
            const pending = this._pendingKeep;
            this._pendingKeep = undefined;
            if (pending !== undefined) this._prune(pending);
        }
    }

    // Stop fetching (the tab was hidden). A finished map stays for the next visit.
    cancel() {
        this._generation++;
        this._cancellable?.cancel();
        this._cancellable = null;
        if (!this._map) this._key = null;
    }

    clear() {
        this.cancel();
        this._key = null;
        this._map = null;
        this._onMap(null);
    }

    // The map was switched off: forget the images, on disk too.
    purge() {
        this.clear();
        this._memory.clear();
        this._prune(0);
    }

    stop() {
        this.cancel();
        this._tiles?.stop();
        this._tiles = null;
        this._map = null;
        this._key = null;
        this._memory.clear();
    }
}
