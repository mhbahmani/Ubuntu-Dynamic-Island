import {AgentsView} from './agents-view.js';
import {CalendarView} from './calendar-view.js';
import {agentIcon} from './agent-icon.js';
import {QuickAsk} from './quick-ask.js';
import {MediaTools} from './media-tools.js';
import {SideArtLayout} from './media-art.js';
import {CommuteView} from './commute-view.js';
import {WeatherView} from './weather-view.js';
import {NotificationsView} from './notifications-view.js';
import {HistoryChart} from './charts.js';
import {RingGauge, BarStrip, MeterBar} from './gauges.js';
import {invalidateBackdrop} from './backdrop.js';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Atk from 'gi://Atk';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import {icon, label, row, column, button, pct, setEnabled, notchToggle} from './widgets.js';
import {formatTime, clampFraction} from '../services/format.js';
import {pageDirection} from '../services/presentation.js';
import {formatCapacity, coreBars} from '../services/proc.js';
import {THEMES, DEFAULT_THEME, artworkPalette} from '../services/themes.js';

// Symbolic theme artwork uses a 16px grid. Keep the native size and an even
// allocation so its strokes do not land on half-pixels at 100% scale.
const NAVIGATION_ICON_SIZE = 16;
// Few tabs spread into spare bar width up to this logical width each, so they
// breathe without turning into wide cells.
export const TAB_MAX_WIDTH = 44;
// Every tab keeps the regular card height; list tabs grow with their content
// up to the expanded-max-height setting. Logical pixels, scaled with the
// display and capped by the monitor budget.
export const REGULAR_HEIGHT = 248;
export const GROWING_PAGES = new Set(['notifications', 'agents']);
// "3.5 of 7.8 GB": one unit when both sides share it.
function capacityPair(used, total) {
    if (used == null) return '—';
    const a = formatCapacity(used);
    if (total == null) return a;
    const b = formatCapacity(total);
    const unit = a.split(' ')[1];
    return unit === b.split(' ')[1] ? `${a.split(' ')[0]} of ${b}` : `${a} of ${b}`;
}

const settingsIcon = new Gio.FileIcon({file: Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('assets/icons/hicolor/scalable/actions/ubuntu-island-settings-symbolic.svg')});

// Expanded island content, split into sections. Each section renders its own
// empty state, tolerates a missing service snapshot (module disabled or
// service gone), and the media section disappears entirely when no player
// exists — the card simply starts with the next section.
export class Card {
    constructor(settings, actions) {
        this._settings = settings;
        this._actions = actions;
        this._canSeek = false;
        this._lengthSec = null;
        this._sectionCount = 0;
        this._pages = new Map();
        this._tabs = new Map();
        this._tabMarkers = new Map();
        this._tabGlyphs = new Map();
        this._tabTitles = new Map();
        this._tabBadges = new Map();
        this._page = null;
        this._manualPage = false;
        // The page left only because it became unavailable (for example, a
        // player gap longer than the media grace period); restored on return.
        this._fallbackFrom = null;
        this._outputRows = new Map();
        this._deviceRows = new Map();

        this.actor = column('ubuntu-island-container');
        this._scroll = new St.ScrollView({style_class: 'ubuntu-island-scroll', overlay_scrollbars: true, x_expand: true, y_expand: true});
        this._scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        // Pages may float controls over their scrolling content (Notifications'
        // corner actions); the stack keeps them fixed while the list scrolls.
        this._scrollStack = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true,
            clip_to_allocation: true});
        this._scrollStack.add_child(this._scroll);
        this.actor.add_child(this._scrollStack);
        this.actor._islandPreferredHeight = width => {
            if (this.quickAskOpen) return this._quickAsk.actor.get_preferred_height(width)[1];
            if (this._page === 'commute')
                this._commuteView.fit(width - this._body.get_theme_node().get_horizontal_padding());
            // Other tabs and their subviews share the regular height; list tabs
            // follow their content between it and the configured maximum. The
            // tab bar heads the card, so a height change never moves it.
            // Overflow belongs in each page's scroll area; compact shortcut
            // Quick Ask is separate.
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const regular = REGULAR_HEIGHT * scale;
            if (!GROWING_PAGES.has(this._page)) return regular;
            const max = Math.max(REGULAR_HEIGHT, this._settings.get_int('expanded-max-height')) * scale;
            // The card carries a fixed size once sized; measure its children.
            const node = this.actor.get_theme_node();
            const natural = this.actor.layout_manager.get_preferred_height(this.actor, width - node.get_horizontal_padding())[1] +
                node.get_vertical_padding() + node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
            return Math.min(max, Math.max(regular, Math.ceil(natural)));
        };
        this.actor._islandFocus = () => {
            if (!this.quickAskOpen) return this._page === 'calendar' && this._calendarView.focusRequestedEvent();
            this._quickAsk.focus(); return true;
        };
        this.actor._islandKeepOpen = () => this.quickAskOpen;
        this._body = column('ubuntu-island-card');
        this._scroll.set_child(this._body);
        this.actor.reactive = true;
        this.actor.x_align = Clutter.ActorAlign.CENTER;
        this.actor.y_align = Clutter.ActorAlign.START;

        if (settings.get_boolean('enable-media')) this._buildMedia();
        if (settings.get_boolean('enable-metrics')) this._buildMetrics();
        if (settings.get_boolean('enable-audio')) this._buildAudio();
        if (settings.get_boolean('enable-bluetooth')) this._buildBluetooth();
        if (settings.get_boolean('enable-weather'))
            this._weatherView = new WeatherView(this._section('WEATHER'), settings, actions);
        this._weatherView?.setViewport(this._scroll);
        if (settings.get_boolean('enable-commute'))
            this._commuteView = new CommuteView(this._section('COMMUTE'), actions, this._scroll);
        if (settings.get_boolean('enable-notifications')) {
            this._notificationsView = new NotificationsView(this._section('NOTIFICATIONS'), settings, actions);
            this._scrollStack.add_child(this._notificationsView.floating);
        }
        if (settings.get_boolean('enable-agents')) {
            this._agentsView = new AgentsView(settings, actions);
            this.actor.add_child(this._agentsView.actor);
            this._pages.set('agents', {box: this._agentsView.actor, available: true});
            this._sectionCount++;
        }
        if (settings.get_boolean('enable-calendar')) {
            this._calendarView = new CalendarView(settings, actions);
            this.actor.add_child(this._calendarView.actor);
            this._pages.set('calendar', {box: this._calendarView.actor, available: true});
            this._sectionCount++;
        }
        this.setPillTitleVisible(settings.get_boolean('pill-show-title'));
        this.setPillArtwork(settings.get_string('pill-media-style') === 'artwork', settings.get_boolean('pill-show-artwork'));
        this._quickAsk = new QuickAsk(settings, actions);
        this._quickAsk.actor.hide(); this.actor.add_child(this._quickAsk.actor);
        this._empty = column('ubuntu-island-empty');
        this._empty.add_child(label(this._sectionCount ? 'Nothing playing' : 'Your island, your way', 'ubuntu-island-track'));
        this._empty.add_child(label(this._sectionCount ? 'Start a track in your music app.' : 'Enable modules in Island preferences.'));
        this._body.add_child(this._empty);
        this._buildNavigation();
        this._syncPages();
        const calendarChanged = settings.connect('changed::enable-calendar', () =>
            this.setCalendarEnabled(settings.get_boolean('enable-calendar')));
        this.actor.connect('destroy', () => {
            settings.disconnect(calendarChanged);
            if (this._navigationFit) GLib.Source.remove(this._navigationFit);
            this._navigationFit = 0;
            if (this._sliderSnap) GLib.Source.remove(this._sliderSnap);
            this._sliderSnap = 0;
            if (this._systemFit) GLib.Source.remove(this._systemFit);
            this._systemFit = 0;
        });
        // Hiding the card mid-hover never delivers a leave-event on Wayland,
        // so hover highlights survive into the next expand and read as a
        // second, different selection indicator. Clear them at unmap.
        this.actor.connect('notify::mapped', () => {
            if (!this.actor.mapped) {
                if (this._navigationFit) GLib.Source.remove(this._navigationFit);
                this._navigationFit = 0;
                this._resetSlider();
                this._settlePage();
                this._shownPage = null;
                this._clearHover(this.actor);
                if (this.quickAskOpen) { this.quickAskOpen = false; this._syncPages(); }
            } else {
                this._queueNavigationFit();
                this._queueSliderSnap();
            }
        });
    }

    _clearHover(actor) {
        actor.remove_style_pseudo_class?.('hover');
        for (let child = actor.get_first_child(); child; child = child.get_next_sibling())
            this._clearHover(child);
    }

    setCalendarEnabled(enabled) {
        if (Boolean(this._calendarView) === enabled) return;
        const focus = global.stage.get_key_focus();
        const restoreFocus = !enabled && focus &&
            (this._calendarView.actor.contains(focus) || this._tabs.get('calendar').contains(focus));
        if (enabled) {
            this._calendarView = new CalendarView(this._settings, this._actions);
            this._calendarView.actor.hide();
            this.actor.insert_child_below(this._calendarView.actor, this._quickAsk.actor);
            this._pages.set('calendar', {box: this._calendarView.actor, available: true});
            this._sectionCount++;
        } else {
            this._pages.delete('calendar');
            if (this._revealing === this._calendarView.actor) this._settlePage();
            this._calendarView.actor.destroy();
            this._calendarView = null;
            this._sectionCount--;
        }
        this._empty.get_child_at_index(0).text = this._sectionCount ? 'Nothing playing' : 'Your island, your way';
        this._empty.get_child_at_index(1).text = this._sectionCount ? 'Start a track in your music app.' : 'Enable modules in Island preferences.';
        this._syncPages();
        if (restoreFocus && this.actor.mapped)
            (this._tabs.get(this._page) ?? this._navigation.get_last_child()).grab_key_focus();
        this._actions.relayout?.();
    }

    setTabIcon(id, name) {
        const glyph = this._tabGlyphs.get(id);
        if (glyph && glyph.icon_name !== name) glyph.icon_name = name;
    }

    // A small count over the glyph's top-right corner. It sits in a zero-size
    // holder, so it never widens the tab or shifts the shared tab strip.
    setTabBadge(id, count, description = '') {
        const tab = this._tabs.get(id);
        if (!tab) return;
        let badge = this._tabBadges.get(id);
        if (!badge && count > 0) {
            const holder = new Clutter.Actor({width: 0, height: 0, x_expand: true, y_expand: true,
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
            badge = label('', 'ubuntu-island-tab-badge', false);
            badge.reactive = false;
            badge.connect('notify::allocation', () => {
                badge.translation_x = -Math.round(badge.width / 2);
                badge.translation_y = -Math.round(badge.height / 2);
            });
            holder.add_child(badge);
            this._tabGlyphs.get(id).get_parent().add_child(holder);
            this._tabBadges.set(id, badge);
        }
        if (badge) {
            badge.text = count > 9 ? '9+' : String(count);
            badge.get_parent().visible = count > 0;
        }
        const title = this._tabTitles.get(id);
        tab.accessible_name = count > 0 && description ? `${title}, ${description}` : title;
    }

    setPillTitleVisible(visible) {
        if (!this._pillTitle) return;
        this._pillTitle.child.icon_name = visible
            ? 'view-reveal-symbolic' : 'view-conceal-symbolic';
        this._pillTitle.set_style_class_name(`ubuntu-island-title-toggle${visible ? '' : ' ubuntu-island-title-hidden'}`);
        this._pillTitle.accessible_name = visible
            ? 'Hide the track name in the notch' : 'Show the track name in the notch';
    }

    // Shared heading and content spacing for each module.
    _section(title) {
        this._sectionCount++;
        const box = column('ubuntu-island-section-box');
        const header = row('ubuntu-island-section-heading');
        const heading = label(title, 'ubuntu-island-header');
        heading.x_expand = true;
        header.add_child(heading);
        box.add_child(header);
        const content = column('ubuntu-island-section');
        box.add_child(content);
        this._body.add_child(box);
        const id = {'NOW PLAYING': 'media', SYSTEM: 'system', SOUND: 'audio', BLUETOOTH: 'bluetooth', WEATHER: 'weather', COMMUTE: 'commute', AGENTS: 'agents', NOTIFICATIONS: 'notifications'}[title];
        const page = {box, header, content, available: true};
        this._pages.set(id, page);
        const setVisible = visible => {
            page.available = visible;
            this._syncPages();
        };
        return {box, header, content, setVisible};
    }

    _buildNavigation() {
        const navigation = row('ubuntu-island-navigation');
        // Expanding marker/overlay descendants must not make the bar consume
        // spare page height. Only the page below it grows.
        navigation.y_expand = false;
        navigation.y_align = Clutter.ActorAlign.START;
        this._navigation = navigation;
        // Tabs pack at their natural, shared width from the leading edge; the
        // freed space holds the page name and Settings stays at the far end.
        this._tabStrip = row('ubuntu-island-tab-strip');
        this._tabStrip.layout_manager.homogeneous = true;
        // One shared marker glides between tabs. It lives in a pass-through
        // overlay so it never takes a slot in the homogeneous strip; the
        // strip alone determines the overlay's size.
        this._tabWrapper = new St.Widget({layout_manager: new Clutter.BinLayout()});
        this._tabWrapper.add_child(this._tabStrip);
        this._tabSlider = new St.Widget({style_class: 'ubuntu-island-tab-slider', reactive: false,
            can_focus: false, track_hover: false, opacity: 0,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.END});
        this._tabWrapper.add_child(this._tabSlider);
        navigation.add_child(this._tabWrapper);
        const queueSnap = () => this._queueSliderSnap();
        this._tabWrapper.connect('notify::allocation', queueSnap);
        this._tabSlider.connect('notify::allocation', queueSnap);
        const items = [
            ['media', 'audio-x-generic-symbolic', 'Now playing'],
            ['system', 'org.gnome.SystemMonitor-symbolic', 'System'],
            ['audio', 'audio-volume-high-symbolic', 'Sound'],
            ['bluetooth', 'bluetooth-symbolic', 'Bluetooth'],
            ['weather', 'weather-clear-symbolic', 'Weather'],
            ['commute', 'find-location-symbolic', 'Commute'],
            ['agents', agentIcon, 'Agents'],
            ['notifications', 'preferences-system-notifications-symbolic', 'Notifications'],
            ['calendar', 'x-office-calendar-symbolic', 'Calendar'],
        ];
        for (const [id, glyph, title] of items) {
            if (!this._pages.has(id) && id !== 'calendar') continue;
            const tab = button(glyph, title, () => this.selectPage(id), NAVIGATION_ICON_SIZE, 'ubuntu-island-tab');
            // Keep the glyph centered on the same axis as the caption and
            // preferences icon; the selection marker must not shift it upward.
            const face = new St.Widget({style_class: 'ubuntu-island-tab-face',
                x_align: Clutter.ActorAlign.CENTER, layout_manager: new Clutter.BinLayout()});
            const glyphActor = icon(glyph, NAVIGATION_ICON_SIZE);
            glyphActor.x_align = Clutter.ActorAlign.CENTER;
            glyphActor.y_align = Clutter.ActorAlign.CENTER;
            face.add_child(glyphActor);
            // Centred at its CSS width (16px); FILL would stretch it to the face.
            const marker = new St.Widget({style_class: 'ubuntu-island-tab-marker',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END});
            // Leave a small gap below the glyph without changing the tab's size.
            marker.connect('style-changed', () => {
                marker.translation_y = 3 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
                this._queueSliderSnap();
            });
            face.add_child(marker);
            tab.set_child(face);
            tab.accessible_role = Atk.Role.PAGE_TAB;
            this._tabStrip.add_child(tab);
            this._tabs.set(id, tab);
            this._tabMarkers.set(id, marker);
            this._tabGlyphs.set(id, glyphActor);
            this._tabTitles.set(id, title);
            // Tab visibility changes move siblings without resizing the strip.
            tab.connect('notify::allocation', queueSnap);
            marker.connect('notify::allocation', queueSnap);
        }
        this._pageCaption = label('', 'ubuntu-island-source ubuntu-island-navigation-caption');
        navigation.add_child(this._pageCaption);
        this._preferencesButton = button(settingsIcon, 'Island preferences',
            () => this._actions.preferences(['calendar', 'notifications'].includes(this._page) ? this._page : undefined), NAVIGATION_ICON_SIZE, 'ubuntu-island-tab');
        // Settings holds the trailing edge whether or not the page name fits.
        this._preferencesButton.x_expand = true;
        this._preferencesButton.x_align = Clutter.ActorAlign.END;
        navigation.add_child(this._preferencesButton);
        // The bar heads the card: tab heights may differ, but the bar never
        // moves under the pointer that opened the island from the notch.
        this.actor.insert_child_at_index(navigation, 0);
        navigation.connect('notify::allocation', () => this._queueNavigationFit());
        // Showing or hiding modules changes the tab strip, not the bar.
        this._tabStrip.connect('notify::allocation', () => this._queueNavigationFit());
        this._pageCaption.connect('style-changed', () => this._queueNavigationFit());
    }

    _queueSystemFit() {
        if (this._systemFit || !this._systemRows || !this.actor.mapped) return;
        // Style changes arrive mid-layout; measure once they settle.
        this._systemFit = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._systemFit = 0;
            this._fitSystem();
            return GLib.SOURCE_REMOVE;
        });
    }

    _fitSystem() {
        if (!this.actor.width) return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Child minimum widths can already exceed the scroll viewport, so
        // measure against the fixed card width, not the row's allocation.
        const available = this.actor.width - this._body.get_theme_node().get_horizontal_padding() - 2 * scale;
        for (const {box, inset} of this._systemRows) {
            const tiles = box.get_children().filter(child => child.visible);
            const spacing = box.get_theme_node().get_length('spacing');
            const needed = tiles.reduce((sum, tile) => sum + tile.get_preferred_width(-1)[0], 0) +
                spacing * Math.max(0, tiles.length - 1);
            box.vertical = needed > available - inset();
        }
    }

    _queueNavigationFit() {
        if (this._navigationFit || !this.actor.mapped) return;
        // Style invalidation can happen during mapping. Defer visibility changes
        // until that operation ends and coalesce the accompanying allocations.
        this._navigationFit = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._navigationFit = 0;
            this._fitNavigation();
            return GLib.SOURCE_REMOVE;
        });
    }

    _fitNavigation(width = this._navigation?.width) {
        if (!this._preferencesButton || !width || !this._navigation.mapped) return;
        const tabs = [...this._tabs.values()].filter(tab => tab.visible);
        const node = this._navigation.get_theme_node();
        const spacing = node.get_length('spacing');
        const stripSpacing = this._tabStrip.get_theme_node().get_length('spacing');
        // Natural width from the face, independent of any width set below.
        const tabWidth = Math.max(0, ...tabs.map(tab =>
            tab.child.get_preferred_width(-1)[1] + tab.get_theme_node().get_horizontal_padding()));
        const stripWidth = tabWidth * tabs.length + stripSpacing * Math.max(0, tabs.length - 1);
        // Reserve the longest available tab name, independent of the selection.
        // Both the icon positions and the caption breakpoint stay fixed while
        // switching pages. CSS padding separates the text from its neighbours.
        const layout = this._pageCaption.clutter_text.get_layout().copy();
        layout.set_width(-1);
        let textWidth = 0;
        // Plain titles: a tab's accessible name may carry a badge description.
        for (const [id, tab] of this._tabs) {
            if (!tab.visible) continue;
            layout.set_text(this._tabTitles.get(id), -1);
            textWidth = Math.max(textWidth, layout.get_pixel_size()[0]);
        }
        const captionWidth = Math.ceil(textWidth + this._pageCaption.get_theme_node().get_horizontal_padding());
        if (this._pageCaption.width !== captionWidth) this._pageCaption.width = captionWidth;
        const available = width - node.get_horizontal_padding() -
            this._preferencesButton.get_preferred_width(-1)[1] - stripWidth - 2 * spacing;
        const captionVisible = Boolean(this._pageCaption.text) && captionWidth <= available;
        this._pageCaption.visible = captionVisible;
        // Remaining width spreads the tabs evenly, up to a cap. It depends on
        // the tab count and caption slot only, so switching pages never moves
        // an icon.
        const spare = Math.max(0, available - (captionVisible ? captionWidth : 0));
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const target = Math.floor(Math.max(tabWidth,
            Math.min(TAB_MAX_WIDTH * scale, tabWidth + spare / Math.max(1, tabs.length))));
        if (this._tabWidth !== target) {
            this._tabWidth = target;
            for (const tab of this._tabs.values()) tab.width = target;
        }
    }

    selectExpansionPage() {
        this._calendarView?.resetToToday();
        const preferred = this._settings.get_string('expand-tab');
        if (preferred === 'last') return;
        // A fixed-tab choice should not be overridden by a player appearing later.
        this._manualPage = true;
        // selectPage already preserves the last available page if the target is absent.
        // Opening snaps the tab marker; only user page changes glide.
        this.selectPage(preferred, false);
    }

    selectPage(id, animate = true) {
        if (!this._pages.get(id)?.available) return;
        this.quickAskOpen = false;
        this._manualPage = true;
        this._fallbackFrom = null;
        this._page = id;
        this._syncPages(animate);
        this._actions.relayout?.();
    }

    // Tab marker glide: 75% of the opening duration, honouring both the
    // extension and desktop reduced-motion settings (see Island._animationMs).
    _sliderMs() {
        if (this._settings.get_boolean('disable-animations')) return 0;
        try {
            if (!St.Settings.get().enable_animations) return 0;
        } catch {
            // St.Settings unavailable; the user preference still applies.
        }
        return Math.round(0.75 * Math.max(0, Math.min(500, this._settings.get_int('animation-duration'))));
    }

    // Slider translation that puts it over the selected tab's own marker, from
    // actual allocations in wrapper coordinates (independent of the card's
    // expansion scale). Null when no selected tab is visible.
    _sliderTarget() {
        const slider = this._tabSlider, wrapper = this._tabWrapper;
        const tab = this._tabs.get(this._page), marker = this._tabMarkers.get(this._page);
        if (!tab || !marker || this.quickAskOpen || !this.actor.mapped || !this._navigation.visible ||
            !tab.visible || !wrapper.mapped) return null;
        const box = marker.get_allocation_box();
        const width = box.get_width(), height = box.get_height();
        if (width <= 0 || height <= 0) return null;
        let x = box.x1, y = box.y1 + marker.translation_y, actor = marker.get_parent();
        for (; actor && actor !== wrapper; actor = actor.get_parent()) {
            const parentBox = actor.get_allocation_box();
            x += parentBox.x1; y += parentBox.y1;
        }
        if (actor !== wrapper) return null;
        const own = slider.get_allocation_box();
        const sliderWidth = own.get_width() || slider.get_preferred_width(-1)[1];
        const sliderHeight = own.get_height() || slider.get_preferred_height(-1)[1];
        return [Math.round(x + (width - sliderWidth) / 2 - own.x1),
            Math.round(y + height - sliderHeight - own.y1)];
    }

    _placeSlider(animate = false) {
        const slider = this._tabSlider;
        if (!slider) return;
        const target = this._sliderTarget();
        if (!target) { this._resetSlider(); return; }
        const [x, y] = target;
        const duration = animate && this._sliderPlaced ? this._sliderMs() : 0;
        if (duration > 0) {
            // Easing from the current translation keeps interruptions continuous.
            slider.ease({translation_x: x, translation_y: y, duration,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        } else if (!(slider.get_transition('translation-x') && this._sliderGoal?.[0] === x && this._sliderGoal?.[1] === y)) {
            // A layout snap to the goal of a running glide lets it finish.
            slider.remove_all_transitions();
            slider.translation_x = x;
            slider.translation_y = y;
        }
        this._sliderGoal = target;
        this._sliderPlaced = true;
        slider.opacity = 255;
    }

    // Shared tab transition: the incoming page fades in and settles from the
    // side of the selected tab while the marker glides, on the same timing.
    // The outgoing page leaves at once (pages share one column; overlaying
    // both would need a snapshot). Only opacity and translation change, so
    // text never re-lays out. Opening, Quick Ask and availability changes
    // stay instant, as do both reduced-motion settings.
    _revealPage(previous) {
        const box = this._pages.get(this._page)?.box;
        if (this._revealing && this._revealing !== box) this._settlePage();
        const direction = pageDirection([...this._tabs.keys()], previous, this._shownPage);
        const duration = this._sliderMs();
        if (!box || !direction || duration <= 0 || !this.actor.mapped || !this._actions.motionReady?.()) return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._revealing = box;
        box.opacity = 0;
        box.translation_x = direction * 14 * scale;
        box.ease({translation_x: 0, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        box.ease({opacity: 255, duration: Math.round(duration * 0.8), mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => { if (this._revealing === box) this._revealing = null; }});
        // Background blur reads back the framebuffer: widen each partial
        // frame of the transition to a full backdrop repaint.
        box.get_transition('opacity')?.connect('new-frame', () => invalidateBackdrop(this.actor));
    }

    _settlePage() {
        const box = this._revealing;
        this._revealing = null;
        if (!box) return;
        box.remove_transition('opacity');
        box.remove_transition('translation-x');
        box.opacity = 255;
        box.translation_x = 0;
    }

    _resetSlider() {
        if (this._sliderSnap) GLib.Source.remove(this._sliderSnap);
        this._sliderSnap = 0;
        if (!this._tabSlider) return;
        this._tabSlider.remove_all_transitions();
        this._tabSlider.opacity = 0;
        this._sliderPlaced = false;
        this._sliderGoal = null;
    }

    _queueSliderSnap() {
        if (this._sliderSnap || !this._tabSlider || !this.actor.mapped) return;
        // Allocation notifications arrive during layout: coalesce them and
        // place the slider afterwards. Translation never queues a relayout.
        this._sliderSnap = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sliderSnap = 0;
            this._placeSlider(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    cyclePage(direction = 1) {
        const available = [...this._tabs.keys()].filter(id => this._pages.get(id)?.available);
        if (!available.length) return;
        const index = available.indexOf(this._page);
        const id = available[(Math.max(0, index) + direction + available.length) % available.length];
        this.selectPage(id);
        if (this.actor.mapped) this._tabs.get(id).grab_key_focus();
    }

    _syncPages(animateSlider = false) {
        if (this._pages.get(this._fallbackFrom)?.available) {
            this._page = this._fallbackFrom;
            this._fallbackFrom = null;
        }
        if (!this._pages.get(this._page)?.available) {
            // A disabled module's page is removed; re-enabling it must not
            // change the current tab.
            if (this._pages.has(this._page)) this._fallbackFrom ??= this._page;
            this._page = [...this._pages].find(([, page]) => page.available)?.[0] ?? null;
        }
        const previous = this._shownPage;
        this._shownPage = this.quickAskOpen ? null : this._page;
        this._scroll.visible = !this.quickAskOpen && !['agents', 'calendar'].includes(this._page);
        this._scrollStack.visible = this._scroll.visible;
        if (this._notificationsView)
            this._notificationsView.floating.visible = !this.quickAskOpen && this._page === 'notifications';
        if (this._quickAsk) this._quickAsk.actor.visible = Boolean(this.quickAskOpen);
        if (this._navigation) this._navigation.visible = !this.quickAskOpen;
        for (const [id, page] of this._pages) {
            page.box.visible = !this.quickAskOpen && page.available && id === this._page;
            const tab = this._tabs.get(id);
            if (!tab) continue;
            tab.visible = page.available;
            if (id === this._page) {
                tab.add_style_pseudo_class('checked');
                tab.add_style_class_name('ubuntu-island-tab-selected');
                tab.add_accessible_state(Atk.StateType.SELECTED);
            } else {
                tab.remove_style_pseudo_class('checked');
                tab.remove_style_class_name('ubuntu-island-tab-selected');
                tab.remove_accessible_state(Atk.StateType.SELECTED);
            }
        }
        if (this._pageCaption)
            this._pageCaption.text = {media: 'Now playing', system: 'System', audio: 'Sound', bluetooth: 'Bluetooth', weather: 'Weather', commute: 'Commute', agents: 'Agents', notifications: 'Notifications', calendar: 'Calendar'}[this._page] ?? '';
        const calendarTab = this._tabs.get('calendar');
        if (calendarTab) calendarTab.visible = this._pages.has('calendar');
        if (this._pages.has('calendar')) this.actor.add_style_class_name('ubuntu-island-with-calendar');
        else this.actor.remove_style_class_name('ubuntu-island-with-calendar');
        this._body.set_style_class_name(`ubuntu-island-card${this._page === 'media' ? ' ubuntu-island-card-media' : this._page === 'system' ? ' ubuntu-island-card-system' : this._page === 'weather' ? ' ubuntu-island-card-weather' : this._page === 'commute' ? ' ubuntu-island-card-commute' : this._page === 'agents' ? ' ubuntu-island-card-agents' : ''}`);
        if (this._page === 'audio') this._body.add_style_class_name('ubuntu-island-card-audio');
        if (this._page === 'notifications') this._body.add_style_class_name('ubuntu-island-card-notifications');
        if (this._pages.has('agents')) this.actor.add_style_class_name('ubuntu-island-with-agents');
        this._queueNavigationFit();
        this.updateMediaTint();
        if (this._empty) this._empty.visible = !this._page;
        if (this._page !== 'media' && this._mediaTools?.mode)
            this._mediaTools.show(null);
        this._actions.pageChanged?.(this._page);
        // Glide only for user page changes from an already placed marker.
        const glide = animateSlider && this._sliderPlaced;
        this._placeSlider(glide);
        this._revealPage(animateSlider ? previous : null);
        // Layout may still be pending (tabs shown or hidden, quick ask closed);
        // re-snap once it settles. A glide is left to finish.
        if (!glide) this._queueSliderSnap();
    }

    showQuickAsk() {
        this.quickAskOpen = true; this._quickAsk.open(); this._syncPages();
        this._actions.relayout?.();
    }

    _buildMedia() {
        this._mediaSection = this._section('NOW PLAYING');
        this._mediaSection.header.hide();
        // Side-fade face: the cover sits behind the page on the right, fading
        // into the tint (baked once per track in services/art.js), and the
        // player reads over it. Secondary views share the same backdrop.
        const stage = new St.Widget({style_class: 'ubuntu-island-media-stage', layout_manager: new SideArtLayout(),
            x_expand: true, y_expand: true});
        this._cover = new St.Widget({style_class: 'ubuntu-island-cover', content_gravity: Clutter.ContentGravity.RESIZE_FILL,
            visible: false});
        stage.add_child(this._cover);
        const inner = column('ubuntu-island-media-inner');
        inner.x_expand = inner.y_expand = true;
        stage.add_child(inner);
        this._mediaSection.content.add_child(stage);
        const content = column('ubuntu-island-media-main');
        content.y_expand = true;
        inner.add_child(content);

        const sourceRow = row('ubuntu-island-media-source-row');
        this._source = label('PLAYER', 'ubuntu-island-source');
        this._playerPicker = new St.Button({style_class: 'ubuntu-island-player-picker', can_focus: true, reactive: true, track_hover: true,
            x_align: Clutter.ActorAlign.START});
        const sourceFace = row('ubuntu-island-player-chip');
        sourceFace.add_child(icon('multimedia-player-symbolic', 12));
        sourceFace.add_child(this._source);
        sourceFace.add_child(icon('pan-down-symbolic', 10));
        this._playerPicker.set_child(sourceFace);
        this._playerPicker.connect('clicked', () => this._mediaTools.show('players', this._playerPicker));
        sourceRow.add_child(this._playerPicker);
        sourceRow.add_child(new St.Widget({x_expand: true}));
        // Quick controls for the collapsed notch: the artwork (artwork style
        // only) and the track name. Middle-clicking the notch toggles the name.
        this._pillArt = button('image-x-generic-symbolic', 'Hide the artwork in the notch',
            () => this._actions.togglePillArtwork?.(), 14, 'ubuntu-island-title-toggle');
        sourceRow.add_child(this._pillArt);
        this._pillTitle = button('view-reveal-symbolic',
            'Hide the track name in the notch',
            () => this._actions.togglePillTitle?.(), 14, 'ubuntu-island-title-toggle');
        sourceRow.add_child(this._pillTitle);
        content.add_child(sourceRow);

        const details = column('ubuntu-island-media-details');
        this._track = label('', 'ubuntu-island-track');
        this._artist = label('', 'ubuntu-island-artist');
        details.add_child(this._track);
        details.add_child(this._artist);
        // The details take the spare height (top-aligned), so the controls
        // stay at the bottom; no extra row gap, and nothing with enlarged text.
        details.y_expand = true;
        details.y_align = Clutter.ActorAlign.START;
        content.add_child(details);

        const progress = row('ubuntu-island-progress-row');
        this._elapsed = label('0:00', 'ubuntu-island-time');
        this._progressTrack = new Slider.Slider(0);
        this._progressTrack.x_expand = true;
        this._progressTrack.track_hover = true;
        this._progressTrack.accessible_name = 'Track position';
        this._updatingProgress = false;
        this._draggingProgress = false;
        this._progressTrack.connect('drag-begin', () => {
            this._draggingProgress = true;
            this._seekIdentity = this._mediaIdentity;
        });
        this._progressTrack.connect('drag-end', () => {
            this._draggingProgress = false;
            if (this._canSeek && this._lengthSec && this._seekIdentity === this._mediaIdentity) {
                this._elapsed.text = formatTime(this._progressTrack.value * this._lengthSec);
                this._actions.seek(this._progressTrack.value * this._lengthSec);
            } else this.renderProgress(this._mediaState?.positionSec);
        });
        this._progressTrack.connect('notify::value', () => {
            if (this._updatingProgress || !this._canSeek || !this._lengthSec) return;
            if (this._draggingProgress && this._seekIdentity !== this._mediaIdentity) return;
            const target = this._progressTrack.value * this._lengthSec;
            this._elapsed.text = formatTime(target);
            this._mediaTools?.progress(target);
            if (!this._draggingProgress) this._actions.seek(target);
        });
        progress.add_child(this._elapsed);
        progress.add_child(this._progressTrack);
        this._total = label('–:––', 'ubuntu-island-time');
        this._total.add_style_class_name('ubuntu-island-time-end');
        progress.add_child(this._total);
        content.add_child(progress);

        const controls = row('ubuntu-island-transport');
        controls.x_align = Clutter.ActorAlign.CENTER;
        this._shuffle = button('media-playlist-shuffle-symbolic', 'Shuffle', () => this._actions.mediaProperty('Shuffle', !this._mediaState.shuffle), 14, 'ubuntu-island-media-mode');
        this._seekBack = button('media-seek-backward-symbolic', 'Seek backward ten seconds', () => this._seekOffset(-10), 14, 'ubuntu-island-media-mode');
        this._previous = button('media-skip-backward-symbolic', 'Previous track',
            () => this._actions.mediaCommand('Previous'), 16, 'ubuntu-island-ghost');
        this._play = new St.Button({
            style_class: 'ubuntu-island-seal', can_focus: true, reactive: true, track_hover: true,
            accessible_name: 'Play or pause',
        });
        this._play.set_child(icon('media-playback-start-symbolic', 16));
        this._play.connect('clicked', () => this._actions.mediaCommand('PlayPause'));
        for (const property of ['hover', 'pressed', 'reactive'])
            this._play.connect(`notify::${property}`, () => this._stylePlay());
        this._next = button('media-skip-forward-symbolic', 'Next track',
            () => this._actions.mediaCommand('Next'), 16, 'ubuntu-island-ghost');
        this._seekForward = button('media-seek-forward-symbolic', 'Seek forward ten seconds', () => this._seekOffset(10), 14, 'ubuntu-island-media-mode');
        this._repeat = button('media-playlist-repeat-symbolic', 'Repeat', () => {
            const order = ['None', 'Playlist', 'Track'];
            this._actions.mediaProperty('LoopStatus', order[(order.indexOf(this._mediaState.loopStatus) + 1) % order.length]);
        }, 14, 'ubuntu-island-media-mode');
        for (const control of [this._shuffle, this._seekBack, this._previous, this._play, this._next, this._seekForward, this._repeat])
            controls.add_child(control);
        content.add_child(controls);

        const tools = row('ubuntu-island-media-toolbar');
        const addTool = (glyph, title, mode, text = '') => {
            const face = row('ubuntu-island-media-tool-face');
            face.add_child(icon(glyph, 15));
            if (text) face.add_child(label(text, 'ubuntu-island-media-tool-label', false));
            const control = new St.Button({style_class: 'ubuntu-island-media-mode', can_focus: true, reactive: true,
                track_hover: true, child: face, accessible_name: title});
            control.connect('clicked', () => this._mediaTools.show(mode, control));
            tools.add_child(control);
            return control;
        };
        this._lyricsButton = addTool('media-view-subtitles-symbolic', 'Lyrics', 'lyrics', 'Lyrics');
        this._queueButton = addTool('view-list-bullet-symbolic', 'Up next', 'queue', 'Up next');
        tools.add_child(new St.Widget({x_expand: true}));
        this._soundButton = addTool('audio-volume-high-symbolic', 'Volume and sound output', 'sound');
        this._soundButton.visible = this._settings.get_boolean('enable-audio');
        this._openPlayer = button('focus-windows-symbolic', 'Open player', () => this._actions.raisePlayer(), 15, 'ubuntu-island-media-mode');
        tools.add_child(this._openPlayer);
        content.add_child(tools);
        this._mediaError = label('', 'ubuntu-island-error');
        this._mediaError.hide();
        this._mediaTools = new MediaTools(this, inner, content, this._actions);
        inner.add_child(this._mediaError);

        // Hidden until a player shows up.
        this._mediaSection.setVisible(false);
    }

    _buildMetrics() {
        const section = this._section('SYSTEM');
        // The fixed navigation already names this tab; without the repeated
        // heading the tiles fit the regular card without scrolling.
        section.header.hide();
        section.box.add_style_class_name('ubuntu-island-system-section');
        section.content.add_style_class_name('ubuntu-island-system-content');
        // A ring with the percentage, then a column for its name and details.
        const tile = (name, css = '', valueClass) => {
            const box = row(`ubuntu-island-metric ubuntu-island-gauge-tile ${css}`);
            box.x_expand = true;
            const gauge = new RingGauge(valueClass);
            box.add_child(gauge.actor);
            const details = column('ubuntu-island-gauge-details');
            details.x_expand = true;
            box.add_child(details);
            const heading = row('ubuntu-island-metric-heading');
            const title = label(name, 'ubuntu-island-metric-name', false);
            title.x_expand = true;
            heading.add_child(title);
            details.add_child(heading);
            return {box, gauge, value: gauge.label, title, heading, details};
        };
        const top = row('ubuntu-island-metrics');
        this._cpu = tile('CPU');
        // A small number beside the heading; hidden without a CPU sensor.
        this._temperature = label('', 'ubuntu-island-metric-sub ubuntu-island-temperature', false);
        this._temperature.hide();
        this._cpu.heading.add_child(this._temperature);
        this._coreBars = new BarStrip();
        this._cpu.details.add_child(this._coreBars.actor);
        top.add_child(this._cpu.box);

        this._ram = tile('MEMORY');
        this._memoryTotal = label('—', 'ubuntu-island-metric-sub', false);
        this._ram.details.add_child(this._memoryTotal);
        // Swap sits at the bottom of the tile; hidden on machines without it.
        this._swap = column('ubuntu-island-meter-group');
        this._swap.y_expand = true;
        this._swap.y_align = Clutter.ActorAlign.END;
        this._swapLabel = label('', 'ubuntu-island-metric-sub', false);
        this._swap.add_child(this._swapLabel);
        this._swapBar = new MeterBar();
        this._swap.add_child(this._swapBar.actor);
        this._swap.hide();
        this._ram.details.add_child(this._swap);
        top.add_child(this._ram.box);
        section.content.add_child(top);

        const bottom = row('ubuntu-island-metrics');
        // Each row stacks its tiles when enlarged text makes them wider than
        // the card, so nothing is clipped at the right edge.
        this._systemRows = [{box: top, inset: () => 0}, {box: bottom, inset: () => 0}];
        section.content.connect('style-changed', () => this._queueSystemFit());
        section.content.connect('notify::mapped', () => this._queueSystemFit());
        this.actor.connect('notify::width', () => this._queueSystemFit());
        const network = column('ubuntu-island-metric ubuntu-island-history-tile');
        network.x_expand = true;
        const rates = row('ubuntu-island-network-rates');
        this._rx = label('↓ —', 'ubuntu-island-network-down', false);
        this._tx = label('↑ —', 'ubuntu-island-network-up', false);
        this._tx.x_expand = true;
        rates.add_child(this._rx);
        rates.add_child(this._tx);
        rates.add_child(notchToggle(this._settings, 'pill-show-network', 'network rates'));
        network.add_child(rates);
        // Very large text stacks the two rates rather than cutting them off.
        this._systemRows.unshift({box: rates,
            inset: () => network.get_theme_node().get_horizontal_padding() + 2 * St.ThemeContext.get_for_stage(global.stage).scale_factor});
        this._networkChart = new HistoryChart(true);
        // The chart takes any height the disk tile adds to the row.
        this._networkChart.actor.y_expand = true;
        network.add_child(this._networkChart.actor);
        // Interface names such as wlp0s20f3 plus totals wrap on narrow cards.
        this._iface = label('Network: detecting…', 'ubuntu-island-source', false);
        this._iface.clutter_text.line_wrap = true;
        network.add_child(this._iface);
        bottom.add_child(network);

        // Disk reads only while this tab shows, so the tile waits for its
        // first reading; until then the network tile takes the whole row.
        this._disk = tile('DISK', 'ubuntu-island-disk-tile',
            'ubuntu-island-metric-value ubuntu-island-ring-value ubuntu-island-disk-value');
        this._disk.box.x_expand = false;
        this._diskFree = label('—', 'ubuntu-island-metric-sub', false);
        this._disk.details.add_child(this._diskFree);
        this._disk.details.add_child(label('free', 'ubuntu-island-metric-sub', false));
        this._disk.box.hide();
        bottom.add_child(this._disk.box);
        section.content.add_child(bottom);
    }

    _buildAudio() {
        const section = this._section('SOUND');
        // The fixed navigation already names this tab; use the space for modes.
        section.header.hide();
        const volumeRow = row('ubuntu-island-volume');
        this._mute = button('audio-volume-high-symbolic', 'Mute or unmute output',
            () => this._actions.toggleMute(), 16, 'ubuntu-island-ghost');
        volumeRow.add_child(this._mute);
        this._slider = new Slider.Slider(0.5);
        this._slider.x_expand = true;
        this._slider.accessible_name = 'Output volume';
        this._updatingVolume = false;
        this._draggingVolume = false;
        this._slider.connect('drag-begin', () => {
            this._draggingVolume = true;
        });
        this._slider.connect('drag-end', () => {
            this._draggingVolume = false;
        });
        this._slider.connect('notify::value', () => {
            if (!this._updatingVolume) this._actions.setVolume(this._slider.value);
        });
        volumeRow.add_child(this._slider);
        this._volume = label('—', 'ubuntu-island-metric-value');
        volumeRow.add_child(this._volume);
        section.content.add_child(volumeRow);

        this._outputs = column('ubuntu-island-outputs');
        this._outputStatus = label('Detecting audio outputs…');
        section.content.add_child(this._outputStatus);
        section.content.add_child(this._outputs);
    }

    _buildBluetooth() {
        const section = this._section('BLUETOOTH');
        // The fixed navigation already names this tab. One row carries the
        // summary, the power switch and settings, so devices start at the top.
        section.header.hide();
        const controls = row('ubuntu-island-bluetooth-controls');
        this._btStatus = label('Detecting Bluetooth…');
        this._btStatus.x_expand = true;
        controls.add_child(this._btStatus);
        this._power = this._switch('Bluetooth', () => this._actions.btPower());
        this._power.visible = false;
        controls.add_child(this._power);
        controls.add_child(button('emblem-system-symbolic', 'Open Bluetooth Settings',
            () => Util.spawn(['gnome-control-center', 'bluetooth']), 15, 'ubuntu-island-ghost'));
        section.content.add_child(controls);
        this._btError = label('', 'ubuntu-island-error');
        this._btError.hide();
        section.content.add_child(this._btError);
        this._devices = column('ubuntu-island-devices');
        section.content.add_child(this._devices);
    }

    // A themed on/off switch: the knob slides with the reduced-motion aware
    // tab timing. `checked` follows the service state, never the click alone.
    _switch(name, onToggle) {
        const control = new St.Button({style_class: 'ubuntu-island-switch', can_focus: true, reactive: true,
            track_hover: true, accessible_name: name, accessible_role: Atk.Role.TOGGLE_BUTTON,
            y_align: Clutter.ActorAlign.CENTER});
        control.set_child(new St.Widget({style_class: 'ubuntu-island-switch-knob',
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER}));
        control.connect('clicked', onToggle);
        // St.Button centres its child whatever its alignment, so place the
        // knob against the track's content edges once it is allocated.
        control.child.connect('notify::allocation', () => this._placeSwitch(control, false));
        control.connect('notify::mapped', () => this._placeSwitch(control, false));
        return control;
    }

    _setSwitch(control, checked) {
        if (control.checked === checked) return;
        control.checked = checked;
        this._placeSwitch(control, true);
    }

    _placeSwitch(control, animate) {
        const knob = control.child;
        knob.remove_transition('translation-x');
        if (!control.mapped) return;
        const track = control.get_theme_node().get_content_box(control.get_allocation_box());
        const allocation = knob.get_allocation_box();
        const left = track.x1 - allocation.x1;
        const x = control.checked ? left + Math.max(0, track.get_width() - allocation.get_width()) : left;
        const duration = animate ? Math.min(160, this._sliderMs()) : 0;
        if (duration <= 0) {
            knob.translation_x = x;
            return;
        }
        knob.ease({translation_x: x, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        knob.get_transition('translation-x')?.connect('new-frame', () => invalidateBackdrop(this.actor));
    }

    renderMedia(state) {
        if (!this._mediaSection) return;
        const available = Boolean(state?.available);
        const wasAvailable = this._pages.get('media').available;
        if (available && !wasAvailable && !this._manualPage) this._page = 'media';
        // With no player the whole section is gone, not an empty placeholder.
        this._mediaSection.setVisible(available);
        if (!available) {
            if (this._mediaTools?.mode) this._mediaTools.show(null);
            return;
        }
        this._mediaState = state;
        this._mediaIdentity = JSON.stringify([state.playerId || state.playerName,
            state.trackRevision ?? state.trackId ?? '', state.title]);
        this._track.text = String(state.title ?? 'Unknown title');
        const artist = String(state.artist ?? ''), album = String(state.album ?? '');
        this._artist.clutter_text.set_markup(GLib.markup_escape_text(artist, -1) +
            (album ? `<span alpha="70%">${artist ? '  ·  ' : ''}${GLib.markup_escape_text(album, -1)}</span>` : ''));
        this._artist.accessible_name = [artist, album].filter(Boolean).join(', ');
        this._artist.visible = Boolean(artist || album);
        this._source.text = String(state.playerName || 'Player');
        if (this._playerPicker) this._playerPicker.accessible_name = `Choose player, ${state.playerName}${state.pinned ? ', pinned' : ', automatic'}`;
        if (this._shuffle) {
            this._shuffle.visible = typeof state.shuffle === 'boolean';
            this._repeat.visible = state.loopStatus != null;
            this._mediaTools._checked(this._shuffle, state.shuffle);
            this._mediaTools._checked(this._repeat, state.loopStatus && state.loopStatus !== 'None');
            this._styleChecked(this._shuffle);
            this._styleChecked(this._repeat);
            this._shuffle.accessible_name = state.shuffle ? 'Turn shuffle off' : 'Turn shuffle on';
            this._repeat.child.icon_name = state.loopStatus === 'Track' ? 'media-playlist-repeat-song-symbolic' : 'media-playlist-repeat-symbolic';
            this._repeat.accessible_name = `Repeat: ${{None: 'off', Playlist: 'all', Track: 'one'}[state.loopStatus] || 'unavailable'}`;
            setEnabled(this._shuffle, state.canControl && !state.pending?.includes('Shuffle'));
            setEnabled(this._repeat, state.canControl && !state.pending?.includes('LoopStatus'));
            this._openPlayer.visible = Boolean(state.canRaise);
            this._seekBack.visible = this._seekForward.visible = Boolean(state.canSeek && state.lengthSec);
            this._mediaError.text = state.error || '';
            this._mediaError.visible = Boolean(state.error);
            this._mediaTools.renderMedia(state);
        }
        this._play.child.icon_name = state.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._play.accessible_name = state.status === 'Playing' ? 'Pause' : 'Play';
        setEnabled(this._play, state.canPlayPause ?? state.canControl);
        setEnabled(this._previous, state.canPrevious);
        setEnabled(this._next, state.canNext);
        this._canSeek = Boolean(state.canSeek);
        this._lengthSec = Number.isFinite(state.lengthSec) && state.lengthSec > 0 ? state.lengthSec : null;
        // Render the position from this update, not a zero placeholder that
        // remains visible until the next progress timer tick.
        this.renderProgress(state.positionSec);
    }

    _seekOffset(seconds) {
        if (!this._canSeek || !this._lengthSec) return;
        const target = Math.max(0, Math.min(this._lengthSec, this._progressTrack.value * this._lengthSec + seconds));
        this.renderProgress(target);
        this._actions.seek(target);
    }

    renderArt(content) {
        this._mediaAccent = content?._islandAccent;
        this._cover.content = content?._islandFade ?? null;
        this._cover.visible = Boolean(content?._islandFade);
        this.updateMediaTint();
    }

    // Colour from the artwork: a soft cover-tinted wash from the left and the
    // media controls (play button, timeline, checked toggles) in an accent
    // derived from the cover. Without usable artwork the theme colours apply.
    updateMediaTint() {
        const accent = this._mediaAccent;
        const rgb = Array.isArray(accent) && accent.length === 3 ? accent.map(v => Math.max(0, Math.min(255, Math.round(v)))) : [120, 135, 158];
        const alpha = 0.2 * this._settings.get_int('surface-opacity') / 100;
        this._scroll.set_style(this._page === 'media' ? `border-radius: 0 0 19px 19px; background-gradient-direction: horizontal; background-gradient-start: rgba(${rgb.join(',')},${alpha}); background-gradient-end: rgba(${rgb.join(',')},0);` : '');
        if (!this._play) return;
        const theme = THEMES[this._settings.get_string('color-theme')] ?? THEMES[DEFAULT_THEME];
        const palette = artworkPalette(this._mediaAccent, theme.top, theme.bottom);
        this._mediaPalette = palette;
        this._stylePlay();
        this._progressTrack.set_style(palette
            ? `-barlevel-active-background-color: ${palette.accent}; -barlevel-overdrive-color: ${palette.accent};` : null);
        for (const control of [this._shuffle, this._repeat])
            this._styleChecked(control);
    }

    _stylePlay() {
        const palette = this._mediaPalette;
        const enabled = this._play.reactive;
        this._play.set_style(palette && enabled
            ? `background-color: ${this._play.pressed ? palette.strongPressed : this._play.hover ? palette.strongHover : palette.strong};` : null);
    }

    _styleChecked(control) {
        const palette = this._mediaPalette;
        const checked = control.has_style_pseudo_class('checked');
        control.set_style(palette && checked ? `color: ${palette.accent};` : null);
    }

    setPillArtwork(artworkStyle, visible) {
        if (!this._pillArt) return;
        this._pillArt.visible = artworkStyle;
        this._pillArt.set_style_class_name(`ubuntu-island-title-toggle${visible ? '' : ' ubuntu-island-title-hidden'}`);
        this._pillArt.accessible_name = visible ? 'Hide the artwork in the notch' : 'Show the artwork in the notch';
    }

    renderProgress(positionSec) {
        if (!this._progressTrack) return;
        const total = this._lengthSec;
        const position = Number.isFinite(positionSec) ? Math.max(0, Math.min(total ?? Infinity, positionSec)) : null;
        const draggingCurrent = this._draggingProgress && this._seekIdentity === this._mediaIdentity;
        const displayed = draggingCurrent && total ? clampFraction(this._progressTrack.value) * total : position ?? 0;
        this._elapsed.text = formatTime(displayed);
        this._mediaTools?.progress(displayed);
        this._total.text = this._mediaState?.live ? 'Live' : formatTime(total);
        this._total.accessible_name = this._mediaState?.live ? 'Live stream; seek range unavailable' : this._total.text;
        const fraction = this._mediaState?.live ? 1 : total && position != null ? clampFraction(position / total) : 0;
        // Keep the thumb under the pointer while a seek is being dragged.
        if (!draggingCurrent) {
            this._updatingProgress = true;
            this._progressTrack.value = fraction;
            this._updatingProgress = false;
        }
        setEnabled(this._progressTrack, this._canSeek && total);
    }

    renderSystem(state) {
        if (!this._cpu || !state) return;
        // Percentages stay the primary figures; load rides along on the
        // heading line without redundant words.
        this._cpu.gauge.set(state.cpu);
        this._ram.gauge.set(state.memory);
        const load = Number.isFinite(state.loadAvg) ? state.loadAvg.toFixed(2) : '';
        this._cpu.title.clutter_text.set_markup(`CPU <span size="smaller" weight="normal">${load}</span>`);
        this._cpu.value.accessible_name = state.cpu == null
            ? 'CPU usage unavailable' : `CPU usage ${Math.round(state.cpu)} percent`;
        this._cpu.title.accessible_name = state.loadAvg == null
            ? 'Load average unavailable' : `1-minute load average ${state.loadAvg.toFixed(2)}`;
        const bars = coreBars(state.cores);
        this._coreBars.set(bars);
        const busiest = Math.max(...bars.filter(Number.isFinite));
        this._coreBars.actor.accessible_name = Number.isFinite(busiest)
            ? `${state.cores.length} cores, busiest at ${Math.round(busiest)} percent` : 'Per-core usage unavailable';

        this._ram.value.accessible_name = state.memory == null
            ? 'Memory usage unavailable' : `Memory usage ${Math.round(state.memory)} percent`;
        this._memoryTotal.text = capacityPair(state.memoryUsed, state.memoryTotal);
        this._memoryTotal.accessible_name = state.memoryUsed == null
            ? 'Memory usage unavailable'
            : `Memory used ${formatCapacity(state.memoryUsed)}${state.memoryTotal == null ? '' : ` of ${formatCapacity(state.memoryTotal)}`}`;
        this._swap.visible = state.swapUsed != null;
        if (this._swap.visible) {
            this._swapLabel.text = `Swap ${formatCapacity(state.swapUsed)}`;
            this._swapBar.set(state.swapPercent);
            this._swap.accessible_name = `Swap used ${formatCapacity(state.swapUsed)}, ${Math.round(state.swapPercent)} percent`;
        }

        this._rx.text = `↓ ${state.rx ?? '—'}`;
        this._tx.text = `↑ ${state.tx ?? '—'}`;
        if (this._networkIface !== state.iface) this._networkChart.clear();
        this._networkIface = state.iface;
        this._networkChart.push(state.rxBytes, state.txBytes);
        this._rx.accessible_name = `Download ${state.rx ?? 'unavailable'}`;
        this._tx.accessible_name = `Upload ${state.tx ?? 'unavailable'}`;
        const iface = state.iface ?? 'Network unavailable';
        const totals = state.rxTotal != null && state.txTotal != null;
        this._iface.text = totals
            ? `${iface} · ↓ ${formatCapacity(state.rxTotal)} ↑ ${formatCapacity(state.txTotal)}` : iface;
        this._iface.accessible_name = totals
            ? `${iface}: ${formatCapacity(state.rxTotal)} received and ${formatCapacity(state.txTotal)} sent since it connected`
            : iface;
    }

    // Temperature and disk arrive only while this tab is visible.
    renderSystemDetail(detail) {
        if (!this._cpu || !detail) return;
        const celsius = detail.temperature;
        this._temperature.visible = Number.isFinite(celsius);
        if (this._temperature.visible) {
            const fahrenheit = this._settings.get_string('weather-units') === 'fahrenheit';
            const value = Math.round(fahrenheit ? celsius * 9 / 5 + 32 : celsius);
            this._temperature.text = `${value}°`;
            this._temperature.accessible_name = `CPU temperature ${value} degrees ${fahrenheit ? 'Fahrenheit' : 'Celsius'}`;
        }
        const disk = detail.disk;
        if (this._disk.box.visible !== Boolean(disk)) this._queueSystemFit();
        this._disk.box.visible = Boolean(disk);
        if (!disk) return;
        this._disk.gauge.set(disk.percent);
        this._diskFree.text = formatCapacity(disk.freeBytes);
        this._disk.value.accessible_name = `Home disk ${Math.round(disk.percent)} percent full`;
        this._diskFree.accessible_name = `${formatCapacity(disk.freeBytes)} free of ${formatCapacity(disk.sizeBytes)}`;
    }

    renderAudio(state) {
        this._mediaTools?.renderAudio(state);
        if (!this._slider || !state) return;
        const level = state.muted ? 0 : state.volume;
        this._volume.text = state.available ? `${Math.round(level * 100)}%` : '—';
        if (!this._draggingVolume) {
            this._updatingVolume = true;
            this._slider.value = Math.max(0, Math.min(1, level));
            this._updatingVolume = false;
        }
        this._mute.child.icon_name = !state.available || state.muted || level === 0
            ? 'audio-volume-muted-symbolic'
            : level < 0.33 ? 'audio-volume-low-symbolic'
            : level < 0.66 ? 'audio-volume-medium-symbolic' : 'audio-volume-high-symbolic';
        setEnabled(this._mute, state.available);
        setEnabled(this._slider, state.available);
        this._mute.accessible_name = state.muted ? 'Unmute output' : 'Mute output';
        const outputs = state.available ? state.outputs ?? [] : [];
        this._outputStatus.text = !state.available ? 'Sound output unavailable'
            : outputs.length ? '' : 'No output devices found';
        this._outputStatus.visible = Boolean(this._outputStatus.text);
        const ids = new Set(outputs.map(output => output.id));
        for (const [id, item] of this._outputRows) {
            if (!ids.has(id)) { item.destroy(); this._outputRows.delete(id); }
        }
        for (const [index, output] of outputs.entries()) {
            let item = this._outputRows.get(output.id);
            if (!item) {
                item = output.modes ? column() : new St.Button({can_focus: true, reactive: true, track_hover: true, x_expand: true});
                const content = row('ubuntu-island-output-row');
                content.x_expand = true;
                content.add_child(icon(output.modes ? 'audio-headphones-symbolic' : 'audio-speakers-symbolic', 16));
                const text = label('', 'ubuntu-island-output-label');
                text.x_expand = true;
                content.add_child(text);
                item._battery = row('ubuntu-island-output-battery');
                item._battery.y_align = Clutter.ActorAlign.CENTER;
                item._batteryIcon = icon('battery-full-symbolic', 12);
                item._batteryText = label('', 'ubuntu-island-output-note', false);
                item._battery.add_child(item._batteryIcon);
                item._battery.add_child(item._batteryText);
                content.add_child(item._battery);
                const check = icon('object-select-symbolic', 16);
                content.add_child(check);
                if (output.modes) {
                    item.add_child(content);
                    item._modes = row('ubuntu-island-output-modes');
                    item._modeButtons = new Map();
                    item.add_child(item._modes);
                    item._note = label('', 'ubuntu-island-output-note', false);
                    item._note.clutter_text.line_wrap = true;
                    item.add_child(item._note);
                } else {
                    item.set_child(content);
                    item.connect('clicked', () => this._actions.selectOutput(output.id));
                }
                item._name = text;
                item._check = check;
                this._outputs.add_child(item);
                this._outputRows.set(output.id, item);
            }
            item.set_style_class_name(
                `ubuntu-island-output${output.modes ? ' ubuntu-island-output-group' : ''}${output.active ? ' ubuntu-island-output-active' : ''}`);
            item._name.text = String(output.name ?? 'Audio output');
            item._check.opacity = output.active ? 255 : 0;
            const battery = output.battery;
            item._battery.visible = Number.isFinite(battery);
            item._batteryText.text = item._battery.visible ? `${battery}%` : '';
            item._batteryIcon.icon_name = battery <= 10 ? 'battery-empty-symbolic'
                : battery <= 30 ? 'battery-low-symbolic' : battery <= 60 ? 'battery-good-symbolic' : 'battery-full-symbolic';
            const batteryDescription = item._battery.visible ? `, battery ${battery}%` : '';
            item._battery.accessible_name = item._battery.visible ? `Battery ${battery}%` : '';
            item.accessible_name = `${output.active ? 'Active output:' : 'Switch to'} ${output.name}${batteryDescription}`;
            if (output.modes) {
                const modes = new Set(output.modes.map(mode => mode.mode));
                for (const [mode, control] of item._modeButtons) {
                    if (!modes.has(mode)) { control.destroy(); item._modeButtons.delete(mode); }
                }
                for (const [modeIndex, mode] of output.modes.entries()) {
                    let control = item._modeButtons.get(mode.mode);
                    const name = mode.mode === 'music' ? 'Music' : 'Calls · mic';
                    if (!control) {
                        control = new St.Button({can_focus: true, reactive: true, track_hover: true, x_expand: true,
                            style_class: 'ubuntu-island-output-mode'});
                        control.connect('clicked', () => this._actions.selectOutput(control._outputId));
                        item._modeButtons.set(mode.mode, control);
                        item._modes.add_child(control);
                    }
                    control._outputId = mode.id;
                    control.label = `${mode.active ? '✓  ' : ''}${name}`;
                    if (mode.active) control.add_style_pseudo_class('checked');
                    else control.remove_style_pseudo_class('checked');
                    control.accessible_name = `${output.name}${batteryDescription}, ${name}${mode.active ? ', selected' : ''}. ${mode.mode === 'music' ? 'High quality playback; headphone microphone off' : 'Headphone microphone available; lower playback quality'}`;
                    if (item._modes.get_child_at_index(modeIndex) !== control)
                        item._modes.set_child_at_index(control, modeIndex);
                }
                item._note.text = output.modes.some(mode => mode.active && mode.mode === 'calls')
                    ? 'Headphone mic available · lower audio quality'
                    : output.active ? 'High quality · headphone mic off'
                    : 'Music for quality · Calls for the headphone mic';
            }
            if (this._outputs.get_child_at_index(index) !== item)
                this._outputs.set_child_at_index(item, index);
        }
    }

    renderBluetooth(state) {
        if (!this._btStatus || !state) return;
        const devices = state.devices ?? [];
        const connected = devices.filter(d => d.connected).length;
        this._btStatus.text = !state.available ? 'Bluetooth service unavailable'
            : !state.hasAdapter ? 'No Bluetooth adapter found'
            : !state.powered ? 'Bluetooth is off'
            : !devices.length ? 'No paired devices · open Bluetooth Settings'
            : `${connected} connected · ${devices.length} paired`;
        this._power.visible = Boolean(state.available && state.hasAdapter);
        this._setSwitch(this._power, Boolean(state.powered));
        setEnabled(this._power, !state.powerPending);
        this._btError.text = state.error ?? '';
        this._btError.visible = Boolean(state.error);
        const visibleDevices = state.powered ? devices : [];
        const paths = new Set(visibleDevices.map(device => device.path));
        for (const [path, item] of this._deviceRows) {
            if (!paths.has(path)) { item.destroy(); this._deviceRows.delete(path); }
        }
        for (const [index, device] of visibleDevices.entries()) {
            let item = this._deviceRows.get(device.path);
            if (!item) {
                item = new St.Button({can_focus: true, reactive: true, track_hover: true, x_expand: true});
                const content = row('ubuntu-island-device');
                content.x_expand = true;
                content.add_child(icon('bluetooth-symbolic', 16));
                const details = column();
                details.x_expand = true;
                item._name = label('', 'ubuntu-island-device-name');
                item._status = label('', 'ubuntu-island-device-status');
                details.add_child(item._name);
                details.add_child(item._status);
                content.add_child(details);
                item._action = label('', 'ubuntu-island-device-action');
                content.add_child(item._action);
                item.set_child(content);
                item.connect('clicked', () => this._actions.btToggle(item._device));
                this._devices.add_child(item);
                this._deviceRows.set(device.path, item);
            }
            item._device = device;
            item.set_style_class_name('ubuntu-island-device-button');
            item._name.text = String(device.name ?? 'Bluetooth device');
            item._status.text = `${device.connected ? 'Connected' : 'Not connected'}${device.battery == null ? '' : ` · ${device.battery}% battery`}`;
            item._action.text = device.pending ? 'Working…' : device.connected ? 'Disconnect' : 'Connect';
            item.accessible_name = `${item._action.text} ${device.name}, ${item._status.text}`;
            setEnabled(item, !device.pending);
            if (this._devices.get_child_at_index(index) !== item)
                this._devices.set_child_at_index(item, index);
        }
    }
}
