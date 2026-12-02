// Frame-by-frame checks in the isolated native preview; never installed.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const delay = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve(); return GLib.SOURCE_REMOVE;
}));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const box = actor => {
    const [x, y] = actor.get_transformed_position(), [width, height] = actor.get_transformed_size();
    return {x, y, width, height, cx: x + width / 2, cy: y + height / 2};
};
// The part of an item that paints: its transformed box, narrowed by its clip.
const shownBox = actor => {
    const whole = box(actor);
    if (!actor.has_clip) return whole;
    const [x, , width] = actor.get_clip(), ratio = whole.width / Math.max(1, actor.width);
    return {...whole, x: whole.x + x * ratio, width: width * ratio};
};
async function settled(surface, state) {
    for (let i = 0; i < 200 && (surface.state !== state ||
        (state === 'collapsed' && surface.actor.get_transition('width'))); i++) await delay(20);
    assert(surface.state === state, `Motion did not settle ${state}`);
    await delay(40);
}

// Notch content changes glide the docked surface from the centre. Items move
// with the border and fade in or out at their natural widths; without motion
// they snap.
async function checkGlide(app, desktop, scale, tolerance) {
    const surface = app._island, date = app._pill._date;
    const quickSettings = Main.panel.statusArea.quickSettings;
    const profiles = quickSettings._powerProfiles;
    const savedDate = app._settings.get_boolean('pill-show-date');
    let paintId = 0;
    const toggle = async show => {
        await delay(40); // transformed geometry follows the next allocation
        const before = box(surface.actor), samples = [];
        paintId = global.stage.connect('after-paint', () => samples.push({surface: box(surface.actor),
            items: app._pill._content.get_children().filter(actor => actor.visible)
                .map(actor => ({actor, box: shownBox(actor), width: actor.width, opacity: actor.get_paint_opacity()}))}));
        app._settings.set_boolean('pill-show-date', show);
        await delay(80); // the notch re-measures on an idle
        for (let i = 0; i < 100 && surface.actor.get_transition('width'); i++) await delay(20);
        await delay(60);
        global.stage.disconnect(paintId); paintId = 0;
        return {before, after: box(surface.actor), samples};
    };
    try {
        quickSettings._powerProfiles = {quickSettingsItems: [{_proxy: {ActiveProfile: 'balanced'}}]};
        app._settings.set_boolean('pill-show-date', false); await delay(80);
        surface._snapCollapsed();
        for (const show of [true, false]) {
            const {before, after, samples} = await toggle(show);
            const grows = after.width > before.width;
            assert(Math.abs(after.width - before.width) > 10 * scale, 'Date indicator did not change the notch width');
            assert(Math.abs(after.width - surface._collapsedWidth) <= tolerance, 'Glide did not settle at the notch width');
            const between = samples.filter(frame => frame.surface.width > Math.min(before.width, after.width) + tolerance &&
                frame.surface.width < Math.max(before.width, after.width) - tolerance);
            assert(between.length >= 2, `Notch ${grows ? 'widening' : 'narrowing'} snapped without intermediate frames`);
            samples.forEach((frame, i) => {
                assert(Math.abs(frame.surface.cx - before.cx) <= tolerance, 'Notch drifted sideways while gliding');
                assert(Math.abs(frame.surface.height - before.height) <= tolerance, 'Notch height changed while gliding');
                assert(i === 0 || (grows ? frame.surface.width >= samples[i - 1].surface.width - 0.01
                    : frame.surface.width <= samples[i - 1].surface.width + 0.01), 'Notch glide reversed');
            });
            const widths = new Map();
            for (const frame of samples) {
                for (const item of frame.items) {
                    if (!widths.has(item.actor)) widths.set(item.actor, item.width);
                    assert(Math.abs(item.width - widths.get(item.actor)) <= 0.5, 'Notch content reflowed during the glide');
                    if (item.opacity > 25) {
                        assert(item.box.x >= frame.surface.x - tolerance &&
                            item.box.x + item.box.width <= frame.surface.x + frame.surface.width + tolerance,
                        'A notch item crossed the border during the glide');
                    }
                }
            }
            assert(samples.some(frame => frame.items.some(item => item.actor === date &&
                item.opacity > 10 && item.opacity < 245)), `Date indicator did not fade ${show ? 'in' : 'out'}`);
        }
        await checkInPlace(app, scale, tolerance);
        await checkMediaStyle(app, scale, tolerance);
        for (const mode of ['power-saver', 'extension', 'desktop']) {
            quickSettings._powerProfiles.quickSettingsItems[0]._proxy.ActiveProfile = mode;
            app._settings.set_boolean('disable-animations', mode === 'extension');
            desktop.set_boolean('enable-animations', mode !== 'desktop');
            await delay(50);
            for (const show of [true, false]) {
                const {before, after, samples} = await toggle(show);
                assert(samples.every(frame => [before.width, after.width].some(width =>
                    Math.abs(frame.surface.width - width) <= tolerance)), `${mode} notch width change did not snap`);
            }
        }
    } finally {
        if (paintId) global.stage.disconnect(paintId);
        quickSettings._powerProfiles = profiles;
        app._settings.set_boolean('disable-animations', false);
        desktop.set_boolean('enable-animations', true);
        app._settings.set_boolean('pill-show-date', savedDate);
        await delay(80);
        surface._snapCollapsed();
    }
}

// An item that stays but changes text ("1" → "0 · ✓3" and back) glides to its
// new width with its leading edge fixed while the old text fades out under the
// moving edge; nothing vanishes before the glide or crosses a neighbour.
async function checkInPlace(app, scale, tolerance) {
    const pill = app._pill, agents = pill._agents, label = pill._agentsText;
    const saved = {state: app._states.agents, show: app._settings.get_boolean('pill-show-agents')};
    const render = sessions => { app._states.agents = {connected: true, sessions}; app._renderPill(); };
    try {
        app._settings.set_boolean('pill-show-agents', true);
        render([{state: 'working'}]);
        app._island._snapCollapsed(); pill._finishMotion(); await delay(80);
        for (const [sessions, text] of [[[1, 2, 3].map(() => ({state: 'finished'})), '0 · ✓3'], [[{state: 'working'}], '1']]) {
            const start = shownBox(agents), samples = [];
            const startText = label.text;
            let captured = false, capture = null;
            const paintId = global.stage.connect('after-paint', () => {
                const fading = [...pill._layout.ghosts.keys()][0]?.opacity;
                if (!captured && fading > 90 && fading < 170) {
                    captured = true;
                    capture = app._capture(`motion-in-place-${text === '1' ? 'shrink' : 'grow'}`);
                }
                const ghost = [...pill._layout.ghosts.keys()][0];
                // Mid-change the item owns its gliding span; a shrinking item's
                // new content is narrower than that region.
                const item = shownBox(agents), span = pill._resize.get(agents)?.span;
                if (span != null) item.width = Math.max(item.width, span * item.height / Math.max(1, agents.height));
                samples.push({item, label: label.get_paint_opacity(),
                    ghost: ghost ? {text: ghost.text, opacity: ghost.get_paint_opacity(), box: shownBox(ghost)} : null,
                    others: pill._content.get_children().filter(actor => actor.visible && actor !== agents && !pill._layout.ghosts.has(actor))
                        .map(shownBox)});
            });
            render(sessions);
            for (let i = 0; i < 150 && (pill._resize.size || app._island.actor.get_transition('width')); i++) await delay(20);
            await delay(60);
            global.stage.disconnect(paintId);
            await capture;
            const end = shownBox(agents);
            assert(label.text === text, `Agents text did not change to ${text}`);
            const grows = end.width > start.width;
            assert(Math.abs(end.width - start.width) > 8 * scale, 'Agents text change did not change its width');
            const between = samples.filter(frame => frame.item.width > Math.min(start.width, end.width) + tolerance &&
                frame.item.width < Math.max(start.width, end.width) - tolerance);
            assert(between.length >= 2, `In-place ${grows ? 'growth' : 'shrink'} snapped without intermediate frames`);
            for (const frame of between) {
                for (const other of frame.others)
                    assert(other.x + other.width <= frame.item.x + tolerance || other.x >= frame.item.x + frame.item.width - tolerance,
                        'A neighbour overlapped the changing item');
            }
            const ghosted = samples.filter(frame => frame.ghost?.text === startText);
            assert(ghosted.some(frame => frame.ghost.opacity > 10 && frame.ghost.opacity < 245),
                `Old text "${startText}" did not fade out during the glide`);
            for (const frame of ghosted) {
                assert(frame.ghost.box.x >= frame.item.x - tolerance &&
                    frame.ghost.box.x + frame.ghost.box.width <= frame.item.x + frame.item.width + tolerance,
                'Old text showed outside the changing item');
            }
            if (!grows) {
                // The old text is trimmed by the closing edge, not gone first.
                const half = between[Math.floor(between.length / 2)];
                assert(half.ghost && half.ghost.opacity > 25, 'Old text vanished before the shrink was half done');
            }
            assert(samples.some(frame => frame.label > 10 && frame.label < 245), 'New text appeared without a fade');
            assert(pill._layout.ghosts.size === 0 && label.opacity === 255 && !agents.has_clip,
                'In-place change left a ghost, a faded label or a clip');
        }
    } finally {
        app._settings.set_boolean('pill-show-agents', saved.show);
        app._states.agents = saved.state;
        app._renderPill();
        pill._finishMotion();
    }
}

// Switching the music style (playback icon ↔ artwork, cover and level
// indicator) glides the media item between its widths like changed text,
// with no neighbour overlapping it.
async function checkMediaStyle(app, scale, tolerance) {
    const pill = app._pill, media = pill._media;
    const saved = app._settings.get_string('pill-media-style');
    assert(app._states.media?.available, 'Motion check needs the sample player');
    try {
        app._settings.set_string('pill-media-style', 'icon');
        app._island._snapCollapsed(); pill._finishMotion(); await delay(80);
        for (const style of ['artwork', 'icon']) {
            const start = shownBox(media), samples = [];
            const paintId = global.stage.connect('after-paint', () => {
                const item = shownBox(media), span = pill._resize.get(media)?.span;
                if (span != null) item.width = Math.max(item.width, span * item.height / Math.max(1, media.height));
                samples.push({item, others: pill._content.get_children()
                    .filter(actor => actor.visible && actor !== media && !pill._layout.ghosts.has(actor)).map(shownBox)});
            });
            app._settings.set_string('pill-media-style', style);
            for (let i = 0; i < 150 && (pill._resize.size || app._island.actor.get_transition('width')); i++) await delay(20);
            await delay(60);
            global.stage.disconnect(paintId);
            const end = shownBox(media);
            assert(Math.abs(end.width - start.width) > 4 * scale, `${style} style did not change the media width`);
            const between = samples.filter(frame => frame.item.width > Math.min(start.width, end.width) + tolerance &&
                frame.item.width < Math.max(start.width, end.width) - tolerance);
            assert(between.length >= 2, `${style} style change snapped without intermediate frames`);
            for (const frame of between)
                for (const other of frame.others)
                    assert(other.x + other.width <= frame.item.x + tolerance || other.x >= frame.item.x + frame.item.width - tolerance,
                        'A neighbour overlapped the media item during a style change');
            assert(!media.has_clip, 'Style change left a clip on the media item');
        }
    } finally {
        app._settings.set_string('pill-media-style', saved);
        pill._finishMotion();
    }
}

export async function checkMotion(app) {
    const surface = app._island, pill = app._pill.actor, card = app._card.actor;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const tolerance = 1.5 * scale;
    const indicators = ['weather', 'commute', 'agents', 'date'];
    const saved = {duration: app._settings.get_int('animation-duration'),
        disabled: app._settings.get_boolean('disable-animations'),
        width: app._settings.get_int('expanded-width'),
        animations: desktop.get_boolean('enable-animations'),
        indicators: indicators.map(id => app._settings.get_boolean(`pill-show-${id}`))};
    const frames = [];
    let paintId = 0, capture = null;
    app._system?.stop(); // Keep fixture text stable while measuring its motion.
    try {
        desktop.set_boolean('enable-animations', true);
        app._settings.set_boolean('disable-animations', false);
        // Slow enough to inspect intermediate frames even in a nested compositor.
        app._settings.set_int('animation-duration', 500);
        // The nested compositor stalls on its first transition after startup
        // (no frames for >100 ms); warm it up before measuring.
        surface.expand(); await settled(surface, 'expanded');
        surface.collapse(); await settled(surface, 'collapsed');
        await checkGlide(app, desktop, scale, tolerance);
        for (const density of ['compact', 'full']) {
            surface._snapCollapsed();
            indicators.forEach((id, i) => app._settings.set_boolean(`pill-show-${id}`,
                density === 'full' && saved.indicators[i]));
            for (const width of [380, 440]) {
                app._settings.set_int('expanded-width', width);
                for (const mode of ['card', 'quick-ask']) {
                    surface.collapse(); await settled(surface, 'collapsed');
                    app._card.selectPage('media');
                    if (mode === 'quick-ask') app._card.showQuickAsk();
                    await delay(80);
                    const groups = app._pill._content.get_children().filter(actor => actor.visible);
                    const start = {surface: box(surface.actor), pill: box(pill),
                        left: box(groups[0]), right: box(groups.at(-1))};
                    const samples = [];
                    const startTime = GLib.get_monotonic_time();
                    let captured = false;
                    // Observe actual painted frames, not wall-clock polling: the
                    // headless compositor's presentation clock can advance faster.
                    paintId = global.stage.connect('after-paint', () => {
                        samples.push({elapsed: (GLib.get_monotonic_time() - startTime) / 1000,
                            surface: box(surface.actor), pill: box(pill), card: box(card),
                            left: box(groups[0]), right: box(groups.at(-1)), opacity: pill.opacity, cardOpacity: card.opacity,
                            pillWidth: pill.width, cardWidth: card.width, cardHeight: card.height});
                        if (!captured && density === 'compact' && width === 440 && pill.opacity < 200 && pill.opacity > 30) {
                            captured = true;
                            capture = app._capture(`motion-${mode}-opening`);
                        }
                    });
                    surface.expand();
                    assert(surface.actor.translation_y === 0, 'Opening teleported vertically before the first frame');
                    await settled(surface, 'expanded');
                    global.stage.disconnect(paintId); paintId = 0;
                    await capture; capture = null;
                    assert(samples.length >= 3, 'Too few painted frames to verify expansion');
                    const visible = samples.filter(frame => frame.opacity > 10 && frame.opacity < 245);
                    assert(visible.length >= 2, 'Outgoing content disappeared without a visible transition');
                    for (const frame of samples) {
                        assert(Math.abs(frame.surface.cx - start.surface.cx) <= tolerance, 'Surface drifted sideways');
                        assert(Math.abs(frame.pill.cx - frame.surface.cx) <= tolerance, 'Notch content lost its center');
                        assert(Math.abs(frame.card.cx - frame.surface.cx) <= tolerance, 'Card content lost its center');
                        assert(Math.abs(frame.pillWidth - start.pill.width) <= tolerance, 'Notch content reflowed while opening');
                        assert(Math.abs(frame.cardWidth - card.width) <= tolerance, 'Card width changed while opening');
                        assert(Math.abs(frame.cardHeight - card.height) <= tolerance, 'Card height changed while opening');
                    }
                    for (const frame of visible) {
                        assert(frame.left.cx >= start.left.cx - tolerance, 'Left content moved outward');
                        assert(frame.right.cx <= start.right.cx + tolerance, 'Right content moved outward');
                        assert(frame.pill.cy >= start.pill.cy - tolerance, 'Outgoing content moved upward');
                        assert(Math.min(frame.opacity, frame.cardOpacity) < 128, 'Notch and card cross-faded mid-surface');
                    }
                    const last = visible.at(-1);
                    assert(last.left.cx > start.left.cx + scale && last.right.cx < start.right.cx - scale,
                        'Both ends did not converge toward the center');
                    assert(card.scale_x === 1 && card.scale_y === 1 && card.translation_y === 0,
                        'Expanded content retained a transform');
                    if (mode === 'quick-ask')
                        assert(app._card._quickAsk.prompt.contains(global.stage.get_key_focus()),
                            'Quick Ask did not receive focus');
                    frames.push({density, width, mode, start, samples});
                    await app._capture(`motion-${density}-${width}-${mode}`);
                    const open = box(surface.actor), closing = [];
                    let closeCaptured = false;
                    paintId = global.stage.connect('after-paint', () => {
                        closing.push({surface: box(surface.actor), pill: box(pill),
                            pillOpacity: pill.opacity, cardOpacity: card.visible ? card.opacity : 0,
                            state: surface.state, drop: surface.actor.translation_y, tuck: surface.tuck, lift: surface._shape.translation_y,
                            pillWidth: pill.width, cardWidth: card.width, cardHeight: card.height});
                        if (!closeCaptured && density === 'compact' && width === 440 && pill.opacity > 30 && pill.opacity < 200) {
                            closeCaptured = true;
                            capture = app._capture(`motion-${mode}-closing`);
                        }
                    });
                    surface.collapse();
                    await settled(surface, 'collapsed');
                    global.stage.disconnect(paintId); paintId = 0;
                    await capture; capture = null;
                    assert(pill.scale_x === 1 && pill.scale_y === 1 && pill.opacity === 255 && !card.visible,
                        'Closing left faded or scaled content');
                    const end = box(surface.actor);
                    const between = closing.filter(frame => frame.surface.height < open.height - tolerance &&
                        frame.surface.height > end.height + tolerance);
                    assert(between.length >= 2, 'Closing snapped without intermediate frames');
                    const pillWidth = closing[0]?.pillWidth;
                    for (const frame of between) {
                        assert(Math.abs(frame.surface.cx - start.surface.cx) <= tolerance, 'Surface drifted sideways while closing');
                        assert(Math.abs(frame.pill.cx - frame.surface.cx) <= tolerance, 'Notch content lost its center while closing');
                        assert(Math.abs(frame.pillWidth - pillWidth) <= tolerance, 'Notch content reflowed while closing');
                        assert(Math.abs(frame.cardWidth - card.width) <= tolerance, 'Card width changed while closing');
                        assert(Math.min(frame.pillOpacity, frame.cardOpacity) < 128, 'Card and notch cross-faded mid-surface');
                    }
                    assert(between.some(frame => frame.pillOpacity > 10 && frame.pillOpacity < 245),
                        'Incoming notch appeared without a visible transition');
                    // The rounded top slides under the panel edge in step with
                    // the docking drop, so the final shape switch is invisible.
                    const tuck = 21 * scale, drop = 8 * scale;
                    const docking = closing.filter(frame => frame.state === 'collapsing');
                    assert(docking.some(frame => frame.tuck > tolerance && frame.tuck < tuck - tolerance),
                        'Rounded top corners did not tuck gradually');
                    for (const frame of docking) {
                        assert(Math.abs(frame.tuck - tuck * (1 - frame.drop / drop)) <= tolerance,
                            'Corner tuck fell out of step with the docking drop');
                        assert(Math.abs(frame.lift + frame.tuck) <= tolerance, 'Tucked shape lost its bottom edge');
                    }
                    assert(surface.tuck === 0 && surface._shape.translation_y === 0, 'Docked notch kept its tuck');
                    frames.at(-1).closing = closing;
                }
            }
        }
        // Reverse while genuinely in flight, including a close interrupted by a
        // new opening. A stale completion must never hide the reopened layer.
        surface.expand(); await delay(15); surface.collapse(); await delay(15); surface.expand();
        await settled(surface, 'expanded');
        assert(card.visible && card.opacity === 255, 'Interrupted opening hid the card');
        surface.collapse(); await delay(15); surface.expand(); await delay(15); surface.collapse();
        await settled(surface, 'collapsed');
        surface.expand(); await delay(15); surface._snapCollapsed(); await delay(100);
        assert(surface.state === 'collapsed' && !card.visible && pill.opacity === 255,
            'Hidden/snap cleanup left a live transition');
        assert(surface.actor.translation_y === 0 && pill.scale_x === 1 && card.scale_x === 1,
            'Hidden/snap cleanup retained motion transforms');
        // Tab changes: the incoming page fades in and settles from the side of
        // the selected tab while the surface and outgoing page stay still.
        surface.expand(); await settled(surface, 'expanded');
        app._card.selectPage('media', false); await delay(80);
        const pageBox = id => app._card._pages.get(id).box;
        for (const [from, to, side] of [['media', 'system', 1], ['system', 'media', -1]]) {
            const before = box(surface.actor), tabFrames = [];
            paintId = global.stage.connect('after-paint', () => tabFrames.push({surface: box(surface.actor),
                opacity: pageBox(to).opacity, shift: pageBox(to).translation_x,
                outgoing: pageBox(from).visible, outgoingOpacity: pageBox(from).opacity}));
            app._card.selectPage(to);
            assert(Math.sign(pageBox(to).translation_x) === side, `${to} did not enter from the ${side > 0 ? 'right' : 'left'}`);
            await delay(app._card._sliderMs() + 120);
            global.stage.disconnect(paintId); paintId = 0;
            assert(tabFrames.filter(frame => frame.opacity > 10 && frame.opacity < 245).length >= 2,
                `${to} page appeared without a visible transition`);
            for (const [i, frame] of tabFrames.entries()) {
                assert(!frame.outgoing && frame.outgoingOpacity === 255, `${from} page lingered or kept a faded pose`);
                assert(Math.abs(frame.surface.width - before.width) <= tolerance &&
                    Math.abs(frame.surface.height - before.height) <= tolerance, 'Surface resized while switching tabs');
                assert(i === 0 || Math.abs(frame.shift) <= Math.abs(tabFrames[i - 1].shift) + 0.01, `${to} page moved back outward`);
            }
            assert(pageBox(to).opacity === 255 && pageBox(to).translation_x === 0, `${to} page did not settle`);
        }
        app._card.selectPage('system'); app._card.selectPage('audio');
        assert(!pageBox('system').visible && pageBox('system').opacity === 255 && pageBox('system').translation_x === 0,
            'Interrupted tab change left the skipped page mid-transition');
        await delay(app._card._sliderMs() + 120);
        surface.collapse(); await settled(surface, 'collapsed');
        for (const reduced of ['extension', 'desktop']) {
            app._settings.set_boolean('disable-animations', reduced === 'extension');
            desktop.set_boolean('enable-animations', reduced !== 'desktop');
            app._card.showQuickAsk(); surface.expand();
            assert(surface.state === 'expanded' && card.opacity === 255 && card.scale_x === 1,
                `${reduced} reduced motion still animates opening`);
            app._card.selectPage('media'); app._card.selectPage('system');
            assert(!pageBox('system').get_transition('opacity') && pageBox('system').opacity === 255 &&
                pageBox('system').translation_x === 0, `${reduced} reduced motion still animates tab changes`);
            surface.collapse();
            assert(surface.state === 'collapsed' && pill.scale_x === 1 && surface.actor.translation_y === 0,
                `${reduced} reduced motion still animates closing`);
        }
        const file = Gio.File.new_for_path(`${GLib.getenv('ISLAND_PREVIEW_OUTPUT')}/motion.json`);
        file.replace_contents(JSON.stringify(frames), null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        console.log(`[Island Preview] MOTION PASS: centered inward motion, notch width glide, animated close, tab transitions, fixed content sizes, compact/full notch, 380/440px, ${scale * 100}% scale, Quick Ask focus, reversal and reduced motion`);
    } finally {
        if (paintId) global.stage.disconnect(paintId);
        surface._snapCollapsed();
        app._settings.set_int('animation-duration', saved.duration);
        app._settings.set_int('expanded-width', saved.width);
        app._settings.set_boolean('disable-animations', saved.disabled);
        desktop.set_boolean('enable-animations', saved.animations);
        indicators.forEach((id, i) => app._settings.set_boolean(`pill-show-${id}`, saved.indicators[i]));
        app._system?.start();
    }
}
