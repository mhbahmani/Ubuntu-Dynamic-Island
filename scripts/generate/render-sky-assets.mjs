// Development only: renders the Weather tab's Realistic sky layers.
// node scripts/generate/render-sky-assets.mjs   (CHROME=/path/to/chrome to override)
// Every layer is drawn once here and shipped as a PNG; the extension only
// moves, fades and rotates them. Seeds are fixed so output is reproducible.
import {writeFile, mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const folder = resolve('extension/assets/weather/sky');
const chrome = process.env.CHROME || '/usr/bin/google-chrome';
const temporary = await mkdtemp(join(tmpdir(), 'island-sky-'));

function rng(seed) {
    return () => {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

// Soft volumetric clouds: blurred puffs pushed around by fractal noise, drawn
// as a shaded base, a lit body and a highlight.
const TONES = {
    light: {shade: '#b9c6d6', light: '#ffffff', hi: '#ffffff'},
    dark: {shade: '#4a5562', light: '#8f9aa7', hi: '#b7c1cc'},
    night: {shade: '#1f2739', light: '#4c5873', hi: '#7987a3'},
};
const CLOUD = {width: 420, height: 170};
function cloud(seed, tone) {
    const {width: w, height: h} = CLOUD, r = rng(seed), puffs = [], n = 6 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        const rad = h * (.15 + r() * .13) * (1 - Math.abs(u - .5) * .7);
        puffs.push([w * (.2 + .6 * u) + (r() - .5) * w * .07, h * .6 - rad * .35 + (r() - .5) * h * .06, rad]);
    }
    const shapes = (dy, k) => puffs.map(([x, y, rr]) =>
        `<circle cx="${x.toFixed(1)}" cy="${(y + dy).toFixed(1)}" r="${(rr * k).toFixed(1)}"/>`).join('') +
        `<ellipse cx="${w / 2}" cy="${(h * .64 + dy).toFixed(1)}" rx="${(w * .34 * k).toFixed(1)}" ry="${(h * .11 * k).toFixed(1)}"/>`;
    const filter = (id, s, freq, scale, blur) => `<filter id="${id}" x="-25%" y="-35%" width="150%" height="170%">` +
        `<feGaussianBlur in="SourceGraphic" stdDeviation="${blur.toFixed(1)}" result="b"/>` +
        `<feTurbulence type="fractalNoise" baseFrequency="${freq}" numOctaves="4" seed="${s}" result="n"/>` +
        `<feDisplacementMap in="b" in2="n" scale="${scale.toFixed(1)}" xChannelSelector="R" yChannelSelector="G"/></filter>`;
    const t = TONES[tone];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>` +
        filter('a', seed, .012, h * .34, h * .045) + filter('b', seed + 7, .017, h * .26, h * .035) +
        filter('c', seed + 13, .024, h * .2, h * .06) + '</defs>' +
        `<g filter="url(#a)" fill="${t.shade}">${shapes(h * .05, 1)}</g>` +
        `<g filter="url(#b)" fill="${t.light}" opacity=".93">${shapes(-h * .03, .85)}</g>` +
        `<g filter="url(#c)" fill="${t.hi}" opacity=".5">${shapes(-h * .09, .58)}</g></svg>`;
}

// Seamless vertical tiles; anything crossing an edge is repeated on the other side.
function rainTile(w, h, n, length, width, alpha, seed) {
    const r = rng(seed);
    let streaks = '';
    for (let i = 0; i < n; i++) {
        const x = r() * w, y = r() * h, l = length * (.6 + r() * .8), a = alpha * (.45 + r() * .55);
        const rect = top => `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${width}" height="${l.toFixed(1)}" rx="${width / 2}" fill="url(#g)" opacity="${a.toFixed(2)}"/>`;
        streaks += rect(y);
        if (y + l > h) streaks += rect(y - h);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0" stop-color="#dfe9ff" stop-opacity="0"/><stop offset="1" stop-color="#eef4ff"/></linearGradient></defs>${streaks}</svg>`;
}
function snowTile(w, h, n, min, max, alpha, seed) {
    const r = rng(seed);
    let flakes = '';
    for (let i = 0; i < n; i++) {
        const x = r() * w, y = r() * h, rad = min + r() * (max - min), a = alpha * (.55 + r() * .45);
        const xs = [x, ...(x + rad > w ? [x - w] : x - rad < 0 ? [x + w] : [])];
        const ys = [y, ...(y + rad > h ? [y - h] : y - rad < 0 ? [y + h] : [])];
        for (const cx of xs) for (const cy of ys)
            flakes += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rad.toFixed(2)}" fill="url(#f)" opacity="${a.toFixed(2)}"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><radialGradient id="f"><stop offset="0" stop-color="#fff"/>` +
        `<stop offset=".55" stop-color="#fff" stop-opacity=".85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>${flakes}</svg>`;
}
function stars(w, h, n, seed) {
    const r = rng(seed);
    let dots = '';
    for (let i = 0; i < n; i++) {
        const x = r() * w, y = r() * h * .8, rad = .35 + r() * (r() > .9 ? 1.1 : .6);
        dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad.toFixed(2)}" fill="#fff" opacity="${((.35 + r() * .65) * (1 - y / h)).toFixed(2)}"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${dots}</svg>`;
}
const centered = (w, h, css) => `<div style="position:absolute;left:${w / 2}px;top:${h / 2}px;${css}"></div>`;
const SUN_CORE = 'width:46px;height:46px;margin:-23px;border-radius:50%;background:radial-gradient(circle,#fffef8 0%,#fff6d6 55%,#ffe7a1 100%);box-shadow:0 0 14px 5px rgba(255,240,190,.85),0 0 40px 14px rgba(255,214,130,.36)';
const SUN_GLOW = 'width:240px;height:240px;margin:-120px;border-radius:50%;background:radial-gradient(circle,rgba(255,244,214,.62) 0%,rgba(255,226,160,.30) 20%,rgba(255,214,140,.10) 50%,rgba(255,214,140,0) 100%)';
const SUN_RAYS = 'width:320px;height:320px;margin:-160px;border-radius:50%;background:repeating-conic-gradient(from 0deg,rgba(255,246,224,.09) 0deg 3deg,rgba(255,246,224,0) 3deg 15deg);-webkit-mask:radial-gradient(circle,#000 8%,rgba(0,0,0,.5) 36%,transparent 92%)';
const MOON = 'width:34px;height:34px;margin:-17px;border-radius:50%;background:radial-gradient(circle at 34% 38%,rgba(160,155,140,.35) 0 9%,transparent 10%),radial-gradient(circle at 62% 64%,rgba(160,155,140,.28) 0 7%,transparent 8%),radial-gradient(circle at 60% 30%,rgba(160,155,140,.22) 0 5%,transparent 6%),radial-gradient(circle at 40% 40%,#fbf9f1,#ddd8c6 70%,#c9c3ae);box-shadow:0 0 16px 4px rgba(214,226,255,.35),0 0 40px 12px rgba(150,175,235,.16)';
// A brief four-point sparkle for a star that flares.
const GLINT = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><defs>' +
    '<radialGradient id="c"><stop offset="0" stop-color="#fff"/><stop offset=".25" stop-color="#eef3ff" stop-opacity=".8"/><stop offset="1" stop-color="#dbe6ff" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="h"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>' +
    '<linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>' +
    '<circle cx="32" cy="32" r="14" fill="url(#c)"/><rect x="2" y="31.3" width="60" height="1.4" rx=".7" fill="url(#h)"/>' +
    '<rect x="31.3" y="4" width="1.4" height="56" rx=".7" fill="url(#v)"/>' +
    '<g transform="rotate(45 32 32)" opacity=".45"><rect x="14" y="31.5" width="36" height="1" fill="url(#h)"/><rect x="31.5" y="14" width="1" height="36" fill="url(#v)"/></g>' +
    '<circle cx="32" cy="32" r="1.8" fill="#fff"/></svg>';
// A meteor travelling left to right; the head is at the right edge.
const METEOR = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="14"><defs>' +
    '<linearGradient id="t"><stop offset="0" stop-color="#cfdcff" stop-opacity="0"/><stop offset=".7" stop-color="#e2ebff" stop-opacity=".45"/><stop offset="1" stop-color="#fff"/></linearGradient>' +
    '<filter id="g" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="1.6"/></filter></defs>' +
    '<path d="M0 7 L192 5.6 L192 8.4 Z" fill="url(#t)"/><circle cx="192" cy="7" r="4" fill="#dfe8ff" opacity=".7" filter="url(#g)"/>' +
    '<circle cx="192" cy="7" r="1.8" fill="#fff"/></svg>';

const assets = {};
const add = (name, width, height, density, body, extra = {}) => { assets[name] = {width, height, density, body, ...extra}; };
for (const [tone, seeds] of Object.entries({light: [3, 11, 21, 34], dark: [5, 9, 17, 26], night: [3, 21, 41, 52]}))
    seeds.forEach((seed, i) => add(`cloud-${tone}-${i + 1}`, CLOUD.width, CLOUD.height, 1.5, cloud(seed, tone)));
add('rain-far', 140, 220, 2, rainTile(140, 220, 26, 16, 1, .32, 4), {tile: true});
add('rain-near', 190, 280, 2, rainTile(190, 280, 14, 30, 1.6, .5, 8), {tile: true});
add('snow-far', 160, 160, 2, snowTile(160, 160, 34, .8, 1.6, .7, 3), {tile: true});
add('snow-near', 220, 220, 2, snowTile(220, 220, 16, 1.8, 3.2, .9, 9), {tile: true});
add('stars-a', 640, 240, 2, stars(640, 240, 90, 31));
add('stars-b', 640, 240, 2, stars(640, 240, 70, 62));
add('sun-core', 110, 110, 2, centered(110, 110, SUN_CORE));
add('sun-glow', 240, 240, 1, centered(240, 240, SUN_GLOW));
add('sun-rays', 320, 320, 1, centered(320, 320, SUN_RAYS));
add('moon', 120, 120, 2, centered(120, 120, MOON));
add('glint', 64, 64, 2, GLINT);
add('meteor', 200, 14, 2, METEOR);

await mkdir(folder, {recursive: true});
const manifest = {version: 1, assets: {}};
try {
    for (const [name, {width, height, density, body, tile}] of Object.entries(assets)) {
        const html = join(temporary, `${name}.html`), png = join(temporary, `${name}.png`);
        await writeFile(html, `<!doctype html><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block}</style>${body}`);
        const shot = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
            `--force-device-scale-factor=${density}`, `--window-size=${width},${height}`, `--screenshot=${png}`, `file://${html}`], {encoding: 'utf8'});
        if (shot.status) throw Error(`Chrome failed for ${name}: ${shot.stderr}`);
        const pack = spawnSync('python3', ['-c', `from PIL import Image
import sys
src,dest,w,h=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4])
im=Image.open(src).convert('RGBA')
if im.size!=(w,h): raise SystemExit(f'unexpected size {im.size}')
im.save(dest,optimize=True)`, png, join(folder, `${name}.png`), String(width * density), String(height * density)], {stdio: 'inherit'});
        if (pack.status) throw Error(`Packing failed for ${name}`);
        manifest.assets[name] = {width, height, density, ...(tile ? {tile: true} : {})};
        console.log(`${name}: ${width}×${height} @${density}x`);
    }
    await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
} finally { await rm(temporary, {recursive: true, force: true}); }
