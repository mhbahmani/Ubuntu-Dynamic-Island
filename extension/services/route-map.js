import Gio from 'gi://Gio';
import Cogl from 'gi://Cogl';
import {MapTiles} from './map-tiles.js';
import {imageContent} from './art.js';
import {bakeRouteMap, routeMapView} from './route-map-model.js';

// The Commute tab's map: tiles for the visible route only, fetched while the
// tab is on screen, composited and faded once per route (never per frame).
// Hiding the tab cancels outstanding requests; a later visit reuses the image
// or Soup's disk cache. Incomplete maps are not shown.
export class RouteMap {
    constructor(onMap) {
        this._onMap = onMap;
        this._tiles = null;
        this._generation = 0;
        this._key = null;
        this._map = null;
        this._cancellable = null;
    }

    show(points, scale) {
        const view = routeMapView(points, scale);
        const key = view ? JSON.stringify([view.zoom, view.width, view.tiles.map(tile => tile.key), view.pins]) : '';
        if (key === this._key) return;
        this.cancel();
        this._key = key;
        this._map = null;
        this._onMap(null);
        if (!view) return;
        const generation = this._generation;
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._tiles ??= new MapTiles({cacheName: 'commute-map', client: 'CommuteMap', maxSize: 16 * 1024 * 1024});
        Promise.allSettled(view.tiles.map(tile => this._tiles.get(tile.key, cancellable))).then(results => {
            if (generation !== this._generation) return;
            this._cancellable = null;
            if (results.some(result => result.status !== 'fulfilled' || !result.value)) {
                // Retry on the next visit rather than showing gaps.
                this._key = null;
                return;
            }
            const tiles = results.map(({value}, i) => ({...view.tiles[i], pixels: value.get_pixels(),
                stride: value.get_rowstride(), channels: value.get_n_channels(),
                width: value.get_width(), height: value.get_height()}));
            const data = bakeRouteMap(view, tiles);
            this._map = {content: imageContent(data, Cogl.PixelFormat.RGBA_8888, view.width, view.height, view.width * 4),
                pins: view.pins};
            this._onMap(this._map);
        }).catch(error => console.warn(`[Ubuntu Island] Commute map: ${error.message}`));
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

    stop() {
        this.cancel();
        this._tiles?.stop();
        this._tiles = null;
        this._map = null;
        this._key = null;
    }
}
