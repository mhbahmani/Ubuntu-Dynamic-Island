import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {weatherSceneKind} from '../services/weather-model.js';
import {ArtLoader} from '../services/art.js';
import {FRAME_MS, SUBTLE_SECONDS, CLOUD_SIZE, SKY_COLORS, PRECIP, BODY, STARS_SIZE, skyAssets, skyLayout,
    cloudPose, precipPose, bodyPose, starOpacity, rollEvent, eventDelay, subtleEvent, eventPose, skyWind, seededRandom} from '../services/weather-sky.js';
import {invalidateBackdrop} from './backdrop.js';

const ASSET_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('assets/weather/sky');
// Logical size and rendered density of each layer; see assets/weather/sky/manifest.json.
const ASSETS = {
    'sun-core': [110, 110, 2], 'sun-glow': [240, 240, 1], 'sun-rays': [320, 320, 1], moon: [120, 120, 2],
    'stars-a': [STARS_SIZE.width, STARS_SIZE.height, 2], 'stars-b': [STARS_SIZE.width, STARS_SIZE.height, 2],
    glint: [64, 64, 2], meteor: [200, 14, 2],
    'rain-far': [140, 220, 2], 'rain-near': [190, 280, 2], 'snow-far': [160, 160, 2], 'snow-near': [220, 220, 2],
};
const assetSize = name => ASSETS[name] ?? [CLOUD_SIZE.width, CLOUD_SIZE.height, 1.5];
const PRECIP_MARGIN = {x: 70, y: 90};

// Per-tick writes skip values that have not visibly changed, so a slow cloud
// or a hidden effect costs nothing until it moves a whole pixel.
function move(actor, x, y) {
    x = Math.round(x);
    y = Math.round(y);
    if (actor._x === x && actor._y === y) return false;
    actor._x = x;
    actor._y = y;
    actor.set_translation(x, y, 0);
    return true;
}
function fade(actor, value) {
    value = Math.round(value);
    if (actor._o === value) return false;
    actor._o = value;
    actor.opacity = value;
    return true;
}
function turn(actor, degrees) {
    degrees = Math.round(degrees * 4) / 4;
    if (actor._r === degrees) return false;
    actor._r = degrees;
    actor.rotation_angle_z = degrees;
    return true;
}
function grow(actor, scale) {
    scale = Math.round(scale * 500) / 500;
    if (actor._s === scale) return false;
    actor._s = scale;
    actor.set_scale(scale, scale);
    return true;
}

// Layers are positioned with translations only, and never ask for space: the
// sky always takes the surface's size, however far a cloud drifts outside it.
const SkyLayout = GObject.registerClass(
class IslandSkyLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width() { return [0, 0]; }
    vfunc_get_preferred_height() { return [0, 0]; }
    vfunc_allocate(container) {
        const box = new Clutter.ActorBox();
        for (const child of container.get_children()) {
            const [,, width, height] = child.get_preferred_size();
            box.x2 = Math.max(0, width);
            box.y2 = Math.max(0, height);
            child.allocate(box);
        }
    }
});

// Realistic sky built from pre-rendered layers (assets/weather/sky). Each tick
// of one ≤12 fps timer only moves, fades or rotates actors; nothing is drawn
// at runtime. The arrangement depends only on the place, day, condition and
// wind, and time follows the clock: leaving the tab and coming back shows the
// same sky, moved on by the time that passed, as if it kept going.
// No animation source survives hiding, power saver, reduced motion or destruction.
export class WeatherScene {
    constructor(settings, {random = Math.random} = {}) {
        this.settings = settings;
        this.random = random;
        this.kind = null;
        this.arrangement = null;
        this.epoch = GLib.get_monotonic_time();
        this.phase = 0;
        this.active = false;
        this.dead = false;
        this.timer = 0;
        this.frames = 0;
        this.event = null;
        this.contents = new Map();
        this.loaders = new Map();
        this.actor = new St.Widget({style_class: 'ubuntu-island-weather-scene', layout_manager: new SkyLayout(),
            x_expand: true, y_expand: true, clip_to_allocation: true, reactive: false});
        this.theme = St.ThemeContext.get_for_stage(global.stage);
        this.themeId = this.theme.connect('notify::scale-factor', () => this.reload());
        // A tab switch can map the sky before it is laid out: the visibility
        // check then sees no height and no timer starts. Retry once the
        // allocation arrives, so the sky never stays frozen until a revisit.
        this.actor.connect('notify::allocation', () => { this.resize(); this.resume(); });
        this.actor.connect('notify::mapped', () => {
            if (!this.actor.mapped) this.settled = false;
            this.sync();
        });
        this.actor.connect('destroy', () => this.destroy());
        this.opacityId = settings.connect('changed::surface-opacity', () => this.style());
        this.ids = ['weather-motion', 'disable-animations'].map(key => settings.connect(`changed::${key}`, () => this.sync()));
        this.stSettings = St.Settings.get();
        this.motionId = this.stSettings.connect('notify::enable-animations', () => this.sync());
        this.sessionId = Main.sessionMode.connect('updated', () => this.sync());
        this.cancel = new Gio.Cancellable();
        // Missing power-profiles-daemon is allowed. Subscribe once; never poll.
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_AUTO_START,
            null, 'net.hadess.PowerProfiles', '/net/hadess/PowerProfiles', 'net.hadess.PowerProfiles',
            this.cancel, (_source, result) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    if (this.dead) return;
                    this.power = proxy;
                    this.powerId = proxy.connect('g-properties-changed', () => this.sync());
                    this.sync();
                } catch { /* Optional desktop service. */ }
            });
        this.setCondition(null);
    }
    get scale() { return this.theme.scale_factor; }
    get ready() { return this.needed?.every(name => this.contents.has(name)) ?? false; }
    setViewport(viewport) {
        this.viewport = viewport;
        viewport.connect('destroy', () => { this.viewport = null; this.adjustment = null; this.scrollId = 0; this.setActive(false); });
        this.adjustment = viewport.vadjustment;
        this.scrollId = this.adjustment.connect('notify::value', () => {
            if (this.scrollIdle) return;
            this.scrollIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this.scrollIdle = 0;
                this.sync();
                return GLib.SOURCE_REMOVE;
            });
        });
    }
    // Compares layout positions inside the scrolled content with the scroll
    // window. Screen positions are unreliable while the island is still
    // growing open, which used to leave the sky frozen after opening.
    inViewport() {
        const adjustment = this.adjustment;
        if (!this.viewport || !adjustment || adjustment.page_size <= 0) return true;
        const content = this.viewport.get_child?.();
        let y = 0, node = this.actor;
        for (; node && node !== content && node !== this.viewport; node = node.get_parent()) y += node.allocation.y1;
        if (!node) return true;
        return y + this.actor.allocation.get_height() > adjustment.value && y < adjustment.value + adjustment.page_size;
    }
    // Called whenever the island's state changes; a repeat call restarts a
    // timer that an earlier check could not start.
    setActive(active) {
        if (this.active === active) {
            if (active && !this.timer) this.sync();
            return;
        }
        this.active = active;
        this.settled = false;
        this.sync();
    }
    // Start the timer if the sky should be moving but is not (an earlier check
    // ran before layout). A subtle burst that already finished stays finished.
    resume() {
        if (this.timer || this.settled || this.dead || !this.actor.mapped || !this.active || !this.motion()) return;
        this.sync();
    }
    // `seed` names the place and day, so the arrangement stays the same for
    // them; the wind sets drift speed, direction and rain slant.
    setCondition(current, seed = '') {
        const kind = weatherSceneKind(current);
        const wind = skyWind(current);
        const arrangement = `${kind}|${seed}|${wind.direction}|${wind.slant}|${wind.drift}`;
        if (arrangement === this.arrangement) return;
        this.arrangement = arrangement;
        if (kind !== this.kind) {
            this.kind = kind;
            const [top, bottom] = SKY_COLORS[kind];
            this.actor.set_style(`background-gradient-direction: vertical; background-gradient-start: ${top}; background-gradient-end: ${bottom};`);
            this.style();
            this.load();
        }
        this.wind = wind;
        this.seed = seed;
        this.arrange();
        this.sync();
    }
    clock() { return (GLib.get_monotonic_time() - this.epoch) / 1e6; }
    style() { this.actor.opacity = Math.round(255 * Math.max(0, Math.min(100, this.settings.get_int('surface-opacity'))) / 100); }
    // Loads only this condition's layers, decoded for the current scale.
    load() {
        this.needed = skyAssets(this.kind);
        for (const [name, loader] of this.loaders) {
            if (this.needed.includes(name)) continue;
            loader.destroy();
            this.loaders.delete(name);
            this.contents.delete(name);
        }
        for (const name of this.needed) {
            if (this.loaders.has(name)) continue;
            const loader = new ArtLoader();
            this.loaders.set(name, loader);
            const [width, height, density] = assetSize(name);
            const size = Math.round(Math.max(width, height) * Math.min(this.scale, density));
            loader.load(ASSET_DIR.get_child(`${name}.png`).get_uri(), size, content => {
                if (this.dead || !content) return;
                this.contents.set(name, content);
                for (const actor of this.layers?.byAsset.get(name) ?? []) actor.set_content(content);
                invalidateBackdrop(this.actor);
                this.sync();
            }, {cover: false});
        }
    }
    reload() {
        for (const loader of this.loaders.values()) loader.destroy();
        this.loaders.clear();
        this.contents.clear();
        if (this.kind) { this.load(); this.arrange(); }
    }
    layer(name, width, height, parent = this.actor) {
        const actor = new Clutter.Actor({width: width * this.scale, height: height * this.scale, reactive: false});
        actor._w = actor.width;
        actor._h = actor.height;
        actor.set_pivot_point(.5, .5);
        actor.set_content_scaling_filters(Clutter.ScalingFilter.LINEAR, Clutter.ScalingFilter.LINEAR);
        if (name) {
            const content = this.contents.get(name);
            if (content) actor.set_content(content);
            if (!this.layers.byAsset.has(name)) this.layers.byAsset.set(name, []);
            this.layers.byAsset.get(name).push(actor);
        }
        parent.add_child(actor);
        return actor;
    }
    // Rebuilds the layer actors. Runs only when the condition, place, day, wind
    // or scale changes, never per frame or per visit.
    arrange() {
        this.actor.destroy_all_children();
        const previous = this.layout;
        this.layout = skyLayout(this.kind, seededRandom(`${this.seed}|${this.kind}`), this.wind);
        // A new wind speed must not make clouds jump: keep each one where it is.
        if (previous?.kind === this.kind && previous.clouds.length === this.layout.clouds.length && this.size) {
            const width = this.size[0] / this.scale;
            this.layout.clouds.forEach((cloud, i) => {
                const span = width + CLOUD_SIZE.width * cloud.scale + 40;
                const travel = cloudPose(previous.clouds[i], this.phase, width, previous.wind).x + CLOUD_SIZE.width * cloud.scale;
                cloud.x = (((travel - this.layout.wind * cloud.speed * this.phase) / span) % 1 + 1) % 1;
            });
        }
        this.layers = {byAsset: new Map()};
        this.event = null;
        const {layout} = this;
        if (layout.stars) this.layers.stars = ['stars-a', 'stars-b'].map(name => this.layer(name, STARS_SIZE.width, STARS_SIZE.height));
        if (layout.events) {
            this.layers.glints = [0, 1, 2].map(() => this.layer('glint', 64, 64));
            this.layers.meteor = this.layer('meteor', 200, 14);
            this.layers.meteor.set_pivot_point(1, .5);
            for (const actor of [...this.layers.glints, this.layers.meteor]) fade(actor, 0);
        }
        if (layout.body === 'sun') {
            this.layers.glow = this.layer('sun-glow', 240, 240);
            this.layers.rays = this.layer('sun-rays', 320, 320);
            this.layers.core = this.layer('sun-core', 110, 110);
        } else if (layout.body === 'moon') {
            this.layers.moon = this.layer('moon', 120, 120);
        }
        this.layers.clouds = layout.clouds.map(cloud => {
            const actor = this.layer(cloud.asset, CLOUD_SIZE.width * cloud.scale, CLOUD_SIZE.height * cloud.scale);
            fade(actor, 255 * cloud.opacity);
            if (cloud.flip) actor.scale_x = -1;
            return actor;
        });
        this.layers.precip = (PRECIP[layout.precip?.type] ?? []).map(spec => {
            const frame = new Clutter.Actor({layout_manager: new SkyLayout(), reactive: false});
            frame.set_pivot_point(.5, .5);
            frame.rotation_angle_z = layout.precip.angle;
            this.actor.add_child(frame);
            const tile = this.layer(spec.asset, spec.width, spec.height, frame);
            tile.set_content_repeat(Clutter.ContentRepeat.BOTH);
            return {spec, frame, tile};
        });
        this.layers.scrims = ['top', 'bottom'].map(side => {
            const scrim = new St.Widget({style_class: `ubuntu-island-weather-scrim-${side}`, reactive: false});
            this.actor.add_child(scrim);
            return scrim;
        });
        this.size = null;
        this.resize();
        if (this.actor.mapped) this.paint();
    }
    // Sizes that follow the surface: scrims and the oversized precipitation frames.
    resize() {
        if (!this.layers) return;
        const width = this.actor.allocation.get_width(), height = this.actor.allocation.get_height();
        if (width <= 0 || height <= 0) return;
        if (this.size?.[0] === width && this.size?.[1] === height) {
            if (this.actor.mapped) this.paint();
            return;
        }
        this.size = [width, height];
        const s = this.scale;
        const [top, bottom] = this.layers.scrims;
        top.set_size(width, Math.round(height * .38));
        bottom.set_size(width, Math.round(height * .5));
        bottom.translation_y = height - bottom.height;
        for (const {spec, frame, tile} of this.layers.precip) {
            frame.set_size(width + PRECIP_MARGIN.x * 2 * s, height + PRECIP_MARGIN.y * 2 * s);
            frame.set_translation(-PRECIP_MARGIN.x * s, -PRECIP_MARGIN.y * s, 0);
            tile.set_size(frame.width, frame.height + spec.height * s);
        }
        invalidateBackdrop(this.actor);
        if (this.actor.mapped) this.paint();
    }
    motion() {
        const mode = this.settings.get_string('weather-motion');
        if (!this.active || !this.inViewport() || mode === 'off' || this.isPowerSaving() || Main.sessionMode.isLocked ||
            !this.stSettings.enable_animations || this.settings.get_boolean('disable-animations')) return null;
        return mode;
    }
    isPowerSaving() { return this.power?.get_cached_property('ActiveProfile')?.deep_unpack() === 'power-saver'; }
    sync() {
        if (this.timer) GLib.Source.remove(this.timer);
        this.timer = 0;
        if (this.dead || !this.actor.mapped) return;
        const mode = this.motion();
        if (!mode) {
            this.event = null;
            this.paint();
            return;
        }
        // Time follows the clock, so the sky has moved on since it was last seen.
        this.phase = this.clock();
        const started = this.phase;
        if (this.layout.events && (!this.event || this.phase > this.event.start + this.event.duration)) {
            if (mode === 'subtle') {
                this.event = subtleEvent(this.random);
                if (this.event) this.event.start += started;
            } else {
                this.event = rollEvent(this.random, started + eventDelay(this.random, true));
            }
        }
        this.paint();
        this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, FRAME_MS, () => {
            if (!this.actor.mapped || !this.active || !this.inViewport()) { this.timer = 0; return GLib.SOURCE_REMOVE; }
            this.phase = this.clock();
            const elapsed = this.phase - started;
            if (mode === 'live' && this.event && this.phase > this.event.start + this.event.duration)
                this.event = rollEvent(this.random, this.phase + eventDelay(this.random));
            this.paint();
            if (mode === 'subtle' && elapsed >= SUBTLE_SECONDS) { this.timer = 0; this.settled = true; return GLib.SOURCE_REMOVE; }
            return GLib.SOURCE_CONTINUE;
        });
    }
    paint() {
        if (this.dead || !this.actor.mapped || !this.layers) return;
        // The last allocation; reading width/height would ask St for a preferred size.
        const width = this.actor.allocation.get_width(), height = this.actor.allocation.get_height();
        if (width <= 0 || height <= 0) return;
        const s = this.scale, t = this.phase, {layout, layers} = this;
        let changed = false;
        const place = (actor, x, y) => { changed = move(actor, x - actor._w / 2, y - actor._h / 2) || changed; };
        layers.stars?.forEach((actor, i) => {
            changed = move(actor, -layout.stars.offset * Math.max(0, actor._w - width), 0) || changed;
            changed = fade(actor, 255 * layout.stars.density * starOpacity(layout.stars, t, i)) || changed;
        });
        if (layers.core) {
            const x = BODY.sun.x * width, y = BODY.sun.y * height, pose = bodyPose(t);
            for (const actor of [layers.glow, layers.rays, layers.core]) place(actor, x, y);
            changed = turn(layers.rays, pose.rays) || changed;
            changed = grow(layers.glow, pose.glow) || changed;
        }
        if (layers.moon) place(layers.moon, BODY.moon.x * width, BODY.moon.y * height);
        layout.clouds.forEach((cloud, i) => {
            const pose = cloudPose(cloud, t, width / s, layout.wind);
            changed = move(layers.clouds[i], pose.x * s, pose.y * height) || changed;
        });
        for (const {spec, tile} of layers.precip) {
            const pose = precipPose(spec, layout.precip, t);
            changed = move(tile, pose.x * s, pose.y * s) || changed;
        }
        if (layout.events) changed = this.paintEvent(eventPose(this.event, t), width, height) || changed;
        // Most ticks move a slow cloud by under a pixel; skip the blur refresh then.
        if (changed) invalidateBackdrop(this.actor);
        this.frames++;
    }
    paintEvent(pose, width, height) {
        const {glints, meteor} = this.layers;
        let changed = false;
        glints.forEach((actor, i) => {
            const point = pose?.type === 'glint' ? pose.points[i] : null;
            changed = fade(actor, point ? 255 * point.opacity : 0) || changed;
            if (!point || !actor._o) return;
            changed = move(actor, point.x * width - actor._w / 2, point.y * height - actor._h / 2) || changed;
            changed = grow(actor, point.scale) || changed;
            changed = turn(actor, point.rotation) || changed;
        });
        changed = fade(meteor, pose?.type === 'meteor' ? 255 * pose.opacity : 0) || changed;
        if (pose?.type !== 'meteor' || !meteor._o) return changed;
        const s = this.scale;
        changed = move(meteor, pose.x * width + pose.dx * s - meteor._w, pose.y * height + pose.dy * s - meteor._h / 2) || changed;
        return turn(meteor, pose.rotation) || changed;
    }
    destroy() {
        if (this.dead) return;
        this.dead = true;
        if (this.timer) GLib.Source.remove(this.timer);
        this.timer = 0;
        this.cancel.cancel();
        for (const loader of this.loaders.values()) loader.destroy();
        this.loaders.clear();
        this.contents.clear();
        this.theme.disconnect(this.themeId);
        if (this.scrollIdle) GLib.Source.remove(this.scrollIdle);
        this.scrollIdle = 0;
        if (this.scrollId) this.adjustment.disconnect(this.scrollId);
        for (const id of this.ids) this.settings.disconnect(id);
        this.settings.disconnect(this.opacityId);
        this.stSettings.disconnect(this.motionId);
        Main.sessionMode.disconnect(this.sessionId);
        if (this.powerId) this.power.disconnect(this.powerId);
    }
}
