import {project} from './map-model.js';

// The Commute tab's map, independent of GTK and network access. The map fills
// the whole page behind the text. It is drawn at the page's logical size with
// tiles at their normal size (the display scales it up on HiDPI, as web maps
// do), so streets and labels stay readable. The route's points are framed in
// the right-hand part, clear of the text and the controls.
export const DEFAULT_MAP_SIZE = Object.freeze({width: 440, height: 208}); // logical pixels
// Clear of the text (left), the refresh button (top) and the attribution
// line above the controls (bottom).
const FRAME = Object.freeze({left: 0.6, right: 0.92, top: 0.15, bottom: 0.68});
const MAX_ZOOM = 16, MIN_ZOOM = 3, SINGLE_ZOOM = 15;
const MAX_SIDE = 1200;
export const MAP_ATTRIBUTION = '© OpenStreetMap contributors';
export const MAP_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';

const valid = point => point && Number.isFinite(point.latitude) && Number.isFinite(point.longitude);

// Tiles to fetch for `points` (the start, when it is a saved place, and the
// destination) on a map of `size` logical pixels.
export function routeMapView(points, size = DEFAULT_MAP_SIZE) {
    points = (points ?? []).filter(valid);
    const width = Math.round(Math.min(MAX_SIDE, Math.max(64, Number(size?.width) || 0)));
    const height = Math.round(Math.min(MAX_SIDE, Math.max(64, Number(size?.height) || 0)));
    if (!points.length || !Number.isFinite(width) || !Number.isFinite(height)) return null;
    const frameWidth = (FRAME.right - FRAME.left) * width;
    const frameHeight = (FRAME.bottom - FRAME.top) * height;
    const extent = zoom => {
        const projected = points.map(point => project(point, zoom));
        const xs = projected.map(p => p.x), ys = projected.map(p => p.y);
        return {minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys)};
    };
    let zoom = points.length > 1 ? MAX_ZOOM : SINGLE_ZOOM;
    while (points.length > 1 && zoom > MIN_ZOOM) {
        const box = extent(zoom);
        if (box.maxX - box.minX <= frameWidth && box.maxY - box.minY <= frameHeight) break;
        zoom--;
    }
    const box = extent(zoom);
    const left = (box.minX + box.maxX) / 2 - (FRAME.left + FRAME.right) / 2 * width;
    const top = (box.minY + box.maxY) / 2 - (FRAME.top + FRAME.bottom) / 2 * height;
    const count = 2 ** zoom;
    const tiles = [];
    for (let y = Math.max(0, Math.floor(top / 256)); y <= Math.min(count - 1, Math.floor((top + height - 1) / 256)); y++)
        for (let x = Math.floor(left / 256); x <= Math.floor((left + width - 1) / 256); x++)
            tiles.push({key: `${zoom}/${((x % count) + count) % count}/${y}`, x: Math.round(x * 256 - left), y: Math.round(y * 256 - top)});
    const pins = points.map(point => {
        const p = project(point, zoom);
        return {x: (p.x - left) / width, y: (p.y - top) / height};
    });
    return {zoom, width, height, tiles, pins, radius: 19};
}

const smooth = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
// Dark map tone from the standard (light) tiles: lightness is compressed so
// roads, the lightest features, stay brightest, with a little original colour.
const TONE = Uint8Array.from({length: 256}, (_, l) => Math.round(14 + 74 * (l / 255) ** 4));
const BASE = [18, 20, 26];

// Per-channel gains that lean the grey map toward the theme's tint (`tint`
// is the theme's dark gradient stop), keeping its lightness.
export function tintGains(tint) {
    if (!Array.isArray(tint) || tint.length !== 3) return [1, 1, 1];
    const average = Math.max(1, (tint[0] + tint[1] + tint[2]) / 3);
    return tint.map(channel => 1 + 0.45 * (channel / average - 1));
}

// Composite decoded tiles into the faded map, once per route. `tiles` carry
// their placement from routeMapView() and their decoded pixels.
export function bakeRouteMap(view, tiles, tint = null) {
    const {width, height, radius} = view;
    const gains = tintGains(tint);
    const shade = (value, channel) => Math.max(0, Math.min(255, Math.round(value * gains[channel])));
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = shade(BASE[c], c);
    for (const tile of tiles) {
        const x1 = Math.max(0, tile.x), y1 = Math.max(0, tile.y);
        const x2 = Math.min(width, tile.x + tile.width), y2 = Math.min(height, tile.y + tile.height);
        for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) {
            const source = (y - tile.y) * tile.stride + (x - tile.x) * tile.channels, target = (y * width + x) * 4;
            const r = tile.pixels[source], g = tile.pixels[source + 1], b = tile.pixels[source + 2];
            const l = Math.round(0.299 * r + 0.587 * g + 0.114 * b), tone = TONE[l], chroma = 0.22 * l / 255;
            data[target] = shade(tone + (r - l) * chroma, 0);
            data[target + 1] = shade(tone + (g - l) * chroma, 1);
            data[target + 2] = shade(tone + (b - l) * chroma, 2);
        }
    }
    // Faint under the text on the left (the card's tint shows through, so it
    // stays readable), full on the right, easing off toward the controls at
    // the bottom, with the card's rounded bottom corners.
    const across = Float32Array.from({length: width}, (_, x) => 0.16 + 0.84 * smooth(((x + 0.5) / width - 0.3) / 0.38));
    const down = Float32Array.from({length: height}, (_, y) => 1 - 0.35 * smooth(((y + 0.5) / height - 0.6) / 0.4));
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const dx = Math.max(radius - x - 0.5, x + 0.5 - (width - radius), 0), dy = Math.max(y + 0.5 - (height - radius), 0);
        const corner = Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5));
        data[(y * width + x) * 4 + 3] = Math.round(255 * across[x] * down[y] * corner);
    }
    return data;
}

// Disk cache name for a baked map: the tiles, size and tint it was made from.
// Bump the version when the baking changes so old images are not reused.
export function routeMapCacheKey(view, tint) {
    return JSON.stringify([2, view.zoom, view.width, view.height, view.tiles.map(tile => [tile.key, tile.x, tile.y]),
        Array.isArray(tint) ? tint : null]);
}

// Points shown for a route. A route from the current location shows only its
// destination, so live position never reaches the tile server.
export function routeMapPoints(route) {
    if (!route || !valid(route.destination)) return [];
    return route.originMode === 'fixed' && valid(route.origin) ? [route.origin, route.destination] : [route.destination];
}
