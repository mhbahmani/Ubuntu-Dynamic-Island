// Realistic sky for the Weather tab: which pre-rendered layers each condition
// uses, an arrangement that stays put for a place, day and condition, and the
// pose of every layer at time t. Clouds drift and rain slants with the real
// wind. Pure functions only; ui/weather-scene.js applies them to actors.
// Sizes are logical pixels before the display scale.

export const FRAME_MS = 84; // At most 12 fps, matching the project's weather motion cap.
export const SUBTLE_SECONDS = 4;
export const CLOUD_SIZE = {width: 420, height: 170};
const CLOUD_VARIANTS = 4;

// Two-stop sky gradients (top, bottom). Text stays white on all of them.
export const SKY_COLORS = {
    sun: ['#1557ad', '#4f95dc'], clouds: ['#2463a6', '#6fa3d6'],
    rain: ['#28333f', '#4c5866'], snow: ['#45556a', '#718196'],
    night: ['#060b1c', '#1b2b4f'], 'clouds-night': ['#0a1124', '#23314f'],
    'rain-night': ['#0a0e15', '#202a36'], 'snow-night': ['#111824', '#2a3544'],
};

// Ranges are [min, max]; one value is drawn from each per place, day and condition.
const RECIPES = {
    sun: {body: 'sun', wisp: {chance: .5, tone: 'light', y: [.3, .5], scale: [.45, .6], speed: [4, 7], opacity: [.25, .4]}},
    clouds: {body: 'sun', clouds: {tone: 'light', bands: [[-.12, .02], [.08, .22], [.4, .54]], count: [2, 3],
        scale: [.55, .78], speed: [3, 9], opacity: [.62, .88]}},
    rain: {precip: 'rain', clouds: {tone: 'dark', bands: [[-.38, -.26], [-.3, -.16], [-.04, .1]], count: [3, 3],
        scale: [1.05, 1.3], speed: [4, 10], opacity: [.72, 1]}},
    snow: {precip: 'snow', clouds: {tone: 'light', bands: [[-.36, -.26], [-.28, -.16]], count: [2, 2],
        scale: [1.05, 1.25], speed: [3, 6], opacity: [.5, .7]}},
    night: {body: 'moon', stars: 1, events: true},
    'clouds-night': {body: 'moon', stars: .6, events: true, clouds: {tone: 'night', bands: [[.06, .2], [.36, .5]], count: [2, 2],
        scale: [.55, .75], speed: [3, 7], opacity: [.8, .95]}},
    'rain-night': {precip: 'rain', clouds: {tone: 'night', bands: [[-.38, -.26], [-.3, -.16], [-.04, .1]], count: [3, 3],
        scale: [1.05, 1.3], speed: [4, 10], opacity: [.85, 1]}},
    'snow-night': {precip: 'snow', clouds: {tone: 'night', bands: [[-.36, -.26], [-.28, -.16]], count: [2, 2],
        scale: [1.05, 1.25], speed: [3, 6], opacity: [.8, .95]}},
};

// Tiled precipitation, near layer last. Speeds are logical px per second.
export const PRECIP = {
    rain: [{asset: 'rain-far', width: 140, height: 220, speed: 430, opacity: 1},
        {asset: 'rain-near', width: 190, height: 280, speed: 720, opacity: 1}],
    snow: [{asset: 'snow-far', width: 160, height: 160, speed: 16, opacity: 1, sway: .5},
        {asset: 'snow-near', width: 220, height: 220, speed: 30, opacity: 1, sway: 1}],
};

export const BODY = {sun: {x: .82, y: .2}, moon: {x: .82, y: .2}};
export const STARS_SIZE = {width: 640, height: 240};

const pick = (random, [min, max]) => min + random() * (max - min);
const whole = (random, [min, max]) => min + Math.floor(random() * (max - min + 1));
function shuffled(items, random) {
    for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
}

export function skyAssets(kind) {
    const recipe = RECIPES[kind] ?? RECIPES.clouds;
    const assets = new Set();
    const tone = recipe.clouds?.tone ?? recipe.wisp?.tone;
    if (tone) for (let i = 1; i <= CLOUD_VARIANTS; i++) assets.add(`cloud-${tone}-${i}`);
    if (recipe.body === 'sun') ['sun-glow', 'sun-rays', 'sun-core'].forEach(name => assets.add(name));
    if (recipe.body === 'moon') assets.add('moon');
    if (recipe.stars) ['stars-a', 'stars-b'].forEach(name => assets.add(name));
    if (recipe.events) ['glint', 'meteor'].forEach(name => assets.add(name));
    for (const layer of PRECIP[recipe.precip] ?? []) assets.add(layer.asset);
    return [...assets];
}

// Deterministic random numbers, so a place, day and condition always get the
// same sky: reopening the tab or restarting Shell does not reshuffle it.
export function seededRandom(text) {
    let seed = 2166136261;
    for (const char of String(text)) seed = Math.imul(seed ^ char.codePointAt(0), 16777619);
    return () => {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

// Screen motion from the reported wind: "from" degrees (meteorological) and
// km/h. Wind from the west pushes clouds right and slants rain that way;
// stronger wind drifts clouds faster and slants rain more. Without data the
// sky uses a calm, fixed default instead of guessing.
export const CALM_WIND = {direction: 1, slant: 6, drift: 1};
export function skyWind(current) {
    const from = Number(current?.windFrom), speed = Number(current?.wind);
    if (!Number.isFinite(from)) return CALM_WIND;
    const across = -Math.sin(from * Math.PI / 180); // +1 when blowing toward the east
    const strength = Number.isFinite(speed) ? Math.max(0, Math.min(1, speed / 40)) : .3;
    return {direction: across < 0 ? -1 : 1, slant: Math.round(3 + 13 * strength * Math.abs(across)),
        drift: Math.round((.6 + 1.2 * strength) * 10) / 10};
}

// The arrangement: cloud shapes, mirroring, size, height and speed, plus
// precipitation phase, snow sway and star offset, drawn from `random`.
export function skyLayout(kind, random = Math.random, wind = CALM_WIND) {
    const recipe = RECIPES[kind] ?? RECIPES.clouds;
    const variants = shuffled(Array.from({length: CLOUD_VARIANTS}, (_, i) => i + 1), random);
    // Clouds start evenly spread along their wrap-around path, so at least one
    // is usually in view instead of all drifting off-screen together.
    const cloud = (spec, band, i, count = 1) => ({
        asset: `cloud-${spec.tone}-${variants[i % CLOUD_VARIANTS]}`,
        x: (i + pick(random, [.2, .8])) / count, y: pick(random, band), scale: pick(random, spec.scale),
        flip: random() < .5, speed: pick(random, spec.speed) * wind.drift, opacity: pick(random, spec.opacity),
    });
    const clouds = [];
    if (recipe.clouds) {
        const count = whole(random, recipe.clouds.count);
        const bands = recipe.clouds.bands.slice(0, Math.max(count, 1));
        for (let i = 0; i < count; i++) clouds.push(cloud(recipe.clouds, bands[i % bands.length], i, count));
    }
    const wisp = recipe.wisp && random() < recipe.wisp.chance;
    if (wisp) clouds.push(cloud(recipe.wisp, recipe.wisp.y, 0));
    return {
        kind, wind: wind.direction, clouds, body: recipe.body ?? null,
        stars: recipe.stars ? {density: recipe.stars, offset: random(), phase: random() * Math.PI * 2} : null,
        precip: recipe.precip ? {type: recipe.precip, angle: -wind.direction * wind.slant, phase: random(), sway: pick(random, [4, 10])} : null,
        events: Boolean(recipe.events),
    };
}

// Clouds wrap around a span wider than the surface, so a cloud leaves on one
// side and returns from the other without popping into view.
export function cloudPose(cloud, t, width, wind = 1) {
    const w = CLOUD_SIZE.width * cloud.scale;
    const span = width + w + 40;
    const travel = ((cloud.x * span + wind * cloud.speed * t) % span + span) % span;
    return {x: travel - w, y: cloud.y, width: w, height: CLOUD_SIZE.height * cloud.scale};
}

export function precipPose(layer, precip, t) {
    const offset = (precip.phase * layer.height + layer.speed * t) % layer.height;
    return {x: (layer.sway ?? 0) * precip.sway * Math.sin(t * .7), y: offset - layer.height};
}

export function bodyPose(t) {
    return {rays: (t * 2.2) % 360, glow: 1 + .035 * Math.sin(t * .9)};
}

export function starOpacity(stars, t, layer) {
    return .72 + .28 * Math.sin(t * (layer ? 1.3 : .8) + stars.phase + layer * 2);
}

// Night events: a star that flares in one or more places, a meteor on a random
// path, or nothing at all. Positions are fractions of the surface.
const EVENT_WEIGHTS = [['none', .3], ['glint', .4], ['meteor', .3]];
export function rollEvent(random, start, type = null) {
    if (!type) {
        let roll = random();
        type = EVENT_WEIGHTS.find(([, weight]) => (roll -= weight) < 0)?.[0] ?? 'none';
    }
    if (type === 'glint') {
        const count = whole(random, [1, 3]);
        const points = Array.from({length: count}, (_, i) => ({x: pick(random, [.08, .92]), y: pick(random, [.06, .55]),
            delay: i * pick(random, [.45, .8]), spin: pick(random, [-20, 20])}));
        const duration = 1.6 + points[points.length - 1].delay;
        return {type, start, duration, points};
    }
    if (type === 'meteor') {
        const direction = random() < .5 ? -1 : 1;
        return {type, start, duration: pick(random, [.9, 1.3]), direction,
            x: direction > 0 ? pick(random, [.08, .55]) : pick(random, [.45, .92]), y: pick(random, [.03, .3]),
            angle: pick(random, [12, 28]), length: pick(random, [140, 220])};
    }
    return {type: 'none', start, duration: pick(random, [2, 5])};
}

// Live motion waits a while between events; Subtle gets at most one event in
// its four seconds, and sometimes none.
export function eventDelay(random, first = false) {
    return first ? pick(random, [1.5, 5]) : pick(random, [5, 14]);
}
export function subtleEvent(random) {
    if (random() < .35) return null;
    const event = rollEvent(random, pick(random, [.4, 1.4]), random() < .55 ? 'glint' : 'meteor');
    if (event.type === 'glint') {
        // Only glints that finish before the motion stops.
        event.points = event.points.filter(point => event.start + point.delay + 1.6 <= SUBTLE_SECONDS);
        event.duration = 1.6 + event.points[event.points.length - 1].delay;
    }
    return event;
}

const glintCurve = p => p <= 0 || p >= 1 ? 0 : Math.sin(Math.PI * p) ** 2;
export function eventPose(event, t) {
    if (!event || event.type === 'none') return null;
    const local = t - event.start;
    if (local < 0 || local > event.duration) return null;
    if (event.type === 'glint') {
        return {type: 'glint', points: event.points.map(point => {
            const p = (local - point.delay) / 1.6;
            const glow = glintCurve(p);
            return {x: point.x, y: point.y, opacity: glow, scale: .35 + .65 * glow, rotation: point.spin * Math.max(0, Math.min(1, p))};
        })};
    }
    const p = local / event.duration;
    const eased = 1 - (1 - p) ** 2;
    const opacity = p < .15 ? p / .15 : p > .6 ? Math.max(0, (1 - p) / .4) : 1;
    const radians = event.angle * Math.PI / 180;
    const distance = event.length * eased;
    return {type: 'meteor', x: event.x, y: event.y, dx: event.direction * Math.cos(radians) * distance,
        dy: Math.sin(radians) * distance, rotation: event.direction > 0 ? event.angle : 180 - event.angle, opacity};
}
