// Round a small decoded cover once. Alpha clipping also works on St's content
// actors, whose CSS border radius only rounds their background, not the image.
export function roundedCover(pixels, width, height, stride, channels) {
    const side = Math.min(width, height);
    const x0 = Math.floor((width - side) / 2), y0 = Math.floor((height - side) / 2);
    const radius = side * 0.115;
    const data = new Uint8Array(side * side * 4);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
        const source = (y + y0) * stride + (x + x0) * channels, target = (y * side + x) * 4;
        data[target] = pixels[source]; data[target + 1] = pixels[source + 1]; data[target + 2] = pixels[source + 2];
        const dx = Math.max(radius - x - 0.5, x + 0.5 - (side - radius), 0);
        const dy = Math.max(radius - y - 0.5, y + 0.5 - (side - radius), 0);
        const coverage = Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5));
        data[target + 3] = Math.round((channels === 4 ? pixels[source + 3] : 255) * coverage);
    }
    return {data, side};
}

const smooth = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };

// The media card's side artwork, baked once per cover: a square crop that
// fades in from its left edge, eases off toward the controls at the bottom and
// is slightly darkened so text over it stays readable. Its bottom-right corner
// follows the card's rounded corner (about a tenth of the page height), since
// St does not clip content to a border radius. Nothing is drawn later.
export function fadedArtwork(pixels, width, height, stride, channels) {
    const side = Math.min(width, height);
    const radius = side * 0.1;
    const x0 = Math.floor((width - side) / 2), y0 = Math.floor((height - side) / 2);
    const data = new Uint8Array(side * side * 4);
    const across = new Float32Array(side), down = new Float32Array(side);
    for (let i = 0; i < side; i++) {
        const t = (i + 0.5) / side;
        across[i] = smooth(t / 0.78);
        down[i] = 1 - 0.5 * smooth((t - 0.5) / 0.5);
    }
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
        const source = (y + y0) * stride + (x + x0) * channels, target = (y * side + x) * 4;
        for (let c = 0; c < 3; c++) data[target + c] = Math.round(pixels[source + c] * 0.82);
        const alpha = channels === 4 ? pixels[source + 3] : 255;
        const dx = Math.max(x + 0.5 - (side - radius), 0), dy = Math.max(y + 0.5 - (side - radius), 0);
        const corner = Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5));
        data[target + 3] = Math.round(alpha * across[x] * down[y] * corner);
    }
    return {data, side};
}
