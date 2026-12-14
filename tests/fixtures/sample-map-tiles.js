// Offline stand-in for OpenStreetMap tiles: deterministic light "streets",
// parks and water per tile key, decoded like real tiles and baked by the real
// RouteMap. Previews and smoke tests never contact the tile server.
export const sampleMapTiles = {
    async get(key) {
        const [z, x, y] = key.split('/').map(Number);
        let seed = (z * 73856093) ^ (x * 19349663) ^ (y * 83492791);
        const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
        const pixels = new Uint8Array(256 * 256 * 3);
        for (let i = 0; i < pixels.length; i += 3) pixels.set([242, 239, 233], i);
        const rect = (x0, y0, w, h, color) => {
            for (let py = Math.max(0, y0); py < Math.min(256, y0 + h); py++)
                for (let px = Math.max(0, x0); px < Math.min(256, x0 + w); px++) pixels.set(color, (py * 256 + px) * 3);
        };
        rect(Math.floor(random() * 200), Math.floor(random() * 200), 40, 30, [205, 235, 195]);
        if (random() < 0.3) rect(0, Math.floor(random() * 230), 256, 18, [170, 211, 223]);
        for (let i = 0; i < 4; i++) rect(Math.floor(random() * 256), 0, 3 + Math.floor(random() * 4), 256, [255, 255, 255]);
        for (let i = 0; i < 4; i++) rect(0, Math.floor(random() * 256), 256, 3 + Math.floor(random() * 4), [255, 255, 255]);
        if (random() < 0.5) rect(0, Math.floor(random() * 256), 256, 7, [252, 214, 164]);
        return {get_pixels: () => pixels, get_rowstride: () => 256 * 3, get_n_channels: () => 3,
            get_width: () => 256, get_height: () => 256};
    },
    stop() {},
};
