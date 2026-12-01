// Static, full-color Meteocons derivatives. No runtime animation.
// node scripts/generate/render-notch-icons.mjs   (CHROME=/path/to/chrome to override)
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const root = new URL('../../extension/assets/weather/', import.meta.url);
const chrome = process.env.CHROME || '/usr/bin/google-chrome';
const sources = {sun: 'clear-day', night: 'clear-night', clouds: 'partly-cloudy-day',
    'clouds-night': 'partly-cloudy-night', rain: 'rain', snow: 'snow',
    'rain-night': 'partly-cloudy-night-rain', 'snow-night': 'partly-cloudy-night-snow'};
// Square viewports keep each family's rendered scale (58 for cloud scenes, 52
// for sun and night) and are centred on the rendered ink so every condition
// sits balanced top-to-bottom in the notch slot. Precipitation icons are
// measured on each run; the others keep their previously measured boxes.
const SIDE = {sun: 52, night: 52};
const FIXED = {sun: '5.946 5.946 52 52', night: '6.163 5.946 52 52',
    clouds: '-1.088 -1.600 58 58', 'clouds-night': '1.208 1.060 58 58'};
// Static icons cannot show falling motion, so precipitation hangs below the
// cloud instead of at the animation's start point, which overlaps its edge.
// Rain uses three slanted teardrops and snow five round flakes.
const DROP = 'M0-5.4C1.2-3.4 2.4-1.6 2.4.8A2.4 2.4 0 1 1-2.4.8C-2.4-1.6-1.2-3.4 0-5.4Z';
const RAIN = '<defs><linearGradient id="drop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7cbaff"/>' +
    '<stop offset="1" stop-color="#1f66de"/></linearGradient></defs><g data-part="rain">' +
    [[24.5, 53.5], [33, 57], [41.5, 53.5]].map(([x, y]) =>
        `<path transform="translate(${x} ${y}) rotate(14)" fill="url(#drop)" d="${DROP}"/>`).join('') + '</g>';
const SNOW = '<g data-part="snow">' + [[23, 53], [33, 53], [43, 53], [28, 59.5], [38, 59.5]].map(([x, y]) =>
    `<circle cx="${x}" cy="${y}" r="2.6" fill="#f4faff" stroke="#86c3db" stroke-width=".8"/>`).join('') + '</g>';

function derive(name, source) {
    let svg = readFileSync(new URL(`source/${source}.svg`, root), 'utf8')
        .replace(/<animate(?:Transform)?\b[^>]*\/>/g, '')
        .replace(/<animate(?:Transform)?\b[^>]*>[\s\S]*?<\/animate(?:Transform)?>/g, '');
    if (!['sun', 'night'].includes(name)) {
        // One cloud shape and scale for every cloud-bearing condition.
        // Shared cloud grows 5% about its center; keep sun slightly tucked behind it.
        svg = svg.replace(/<path\b[^>]*stroke="#e6effc"[^>]*\/>/,
            '<g data-part="cloud" transform="translate(.694125 3.548) scale(.99225)">$&</g>');
        if (name.endsWith('night')) svg = svg.replace(/<path\b[^>]*stroke="#72b9d5"[^>]*>[\s\S]*?<\/path>/,
            '<g data-part="moon" transform="translate(-3 -2)">$&</g>');
        if (name === 'clouds') svg = svg.replace(/(<circle[\s\S]*?)(<g data-part="cloud")/,
            '<g transform="translate(-1 -2) translate(19 24) scale(1.28) translate(-19 -24)">$1</g>$2');
    }
    if (name.startsWith('rain')) {
        const before = svg;
        svg = svg.replace(/<path\b[^>]*d="M[\d.]+ 43\.03l-\.78 4\.94"[^>]*>(?:<\/path>)?/g, '');
        if (svg === before) throw Error(`${name}: rain drops not found`);
        svg = svg.replace('</svg>', `${RAIN}</svg>`);
    }
    if (name.startsWith('snow')) {
        const before = svg;
        svg = svg.replace(/<g><circle\b[^>]*cy="45"[\s\S]*?<\/g>/g, '');
        if (svg === before) throw Error(`${name}: snowflakes not found`);
        svg = svg.replace('</svg>', `${SNOW}</svg>`);
    }
    return svg;
}

// Render on the original 64-unit canvas at 480 px and read back the ink box.
function inkBox(svg, folder, name) {
    const html = join(folder, `${name}.html`), png = join(folder, `${name}.png`);
    const padded = svg.replace(/viewBox="[^"]*"/, 'viewBox="-8 -8 80 80"').replace('<svg ', '<svg width="480" height="480" ');
    writeFileSync(html, `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${padded}`);
    const shot = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
        '--window-size=480,480', `--screenshot=${png}`, `file://${html}`], {encoding: 'utf8'});
    if (shot.status) throw Error(`Chrome failed for ${name}: ${shot.stderr}`);
    const box = spawnSync('python3', ['-c', `from PIL import Image
import sys
im=Image.open(sys.argv[1]).convert('RGBA').getchannel('A').point(lambda a: 255 if a > 8 else 0)
print(*im.getbbox())`, png], {encoding: 'utf8'});
    if (box.status) throw Error(`Measuring failed for ${name}: ${box.stderr}`);
    return box.stdout.trim().split(' ').map(value => Number(value) / 6 - 8);
}

mkdirSync(new URL('notch/', root), {recursive: true});
const temporary = mkdtempSync(join(tmpdir(), 'island-notch-'));
try {
    for (const [name, source] of Object.entries(sources)) {
        const svg = derive(name, source);
        if (FIXED[name]) {
            writeFileSync(new URL(`notch/${name}.svg`, root), svg.replace(/viewBox="[^"]*"/, `viewBox="${FIXED[name]}"`));
            continue;
        }
        const [left, top, right, bottom] = inkBox(svg, temporary, name);
        const side = SIDE[name] ?? 58;
        const x = ((left + right) / 2 - side / 2).toFixed(3), y = ((top + bottom) / 2 - side / 2).toFixed(3);
        writeFileSync(new URL(`notch/${name}.svg`, root), svg.replace(/viewBox="[^"]*"/, `viewBox="${x} ${y} ${side} ${side}"`));
        console.log(`${name}: viewBox ${x} ${y} ${side} ${side}`);
    }
} finally { rmSync(temporary, {recursive: true, force: true}); }
