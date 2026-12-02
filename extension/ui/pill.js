import {agentCounts, agentSummary} from '../services/agents-model.js';
import {notchDates, todayDay} from '../services/calendar-model.js';
import {NotchDates} from './notch-dates.js';
import {agentIcon} from './agent-icon.js';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MediaTitle} from './media-title.js';
import GLib from 'gi://GLib';
import {notchOrder, notchTime, arrowSvg, weatherSymbol, commuteIndicator, connectionIndicator, cpuDotVisible, textScale} from '../services/notch-model.js';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import {weatherSceneKind, temperature} from '../services/weather-model.js';
import {icon, label, row} from './widgets.js';
import {compactRate} from '../services/format.js';
import {crossfade, glideCurve, itemFrame, SHRUNK_SCALE} from '../services/notch-motion.js';
import {NotchLayout} from './notch-layout.js';

// Compact notch content shown while collapsed. The St.Button gives keyboard
// focus semantics and an accessibility name for the toggle action.
export class Pill {
    constructor(onToggle, onToggleTitle, onChanged, onEvent) {
        this.actor = new St.Button({
            style_class: 'ubuntu-island-pill',
            can_focus: true,
            reactive: true,
            accessible_name: 'Open Ubuntu Island',
        });
        this.actor.connect('clicked', onToggle);
        this.actor.connect('button-press-event', (actor, event) => {
            if (event.get_button() !== 2 || !onToggleTitle) return Clutter.EVENT_PROPAGATE;
            onToggleTitle();
            return Clutter.EVENT_STOP;
        });
        this._layout = new NotchLayout();
        const content = new St.Widget({style_class: 'ubuntu-island-pill-content',
            layout_manager: this._layout, x_expand: true});
        content.connect('style-changed', () => {
            this._layout.spacing = content.get_theme_node().get_length('spacing');
            this._layout.layout_changed();
        });
        this._content = content;
        this._motion = new Map();
        this._resize = new Map();
        this._baseOpacity = new Map();
        this._timeline = null;
        // The peek overlays the indicators at their width; a zero natural
        // size keeps a long title from widening the notch.
        const face = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true});
        face.add_child(content);
        this._peek = row('ubuntu-island-pill-peek');
        this._peek.set({x_expand: true, natural_width: 0, natural_height: 0, opacity: 0, visible: false});
        this._peekIcon = icon('preferences-system-notifications-symbolic', 14);
        this._peekText = label('', 'ubuntu-island-pill-title');
        this._peekText.x_expand = true;
        this._peek.add_child(this._peekIcon);
        this._peek.add_child(this._peekText);
        face.add_child(this._peek);
        this.actor.set_child(face);
        this._peekTimer = 0;
        this._textScale = 1;
        this._cpuShown = false;

        this._mediaIcon = icon('audio-x-generic-symbolic', 14);
        this._mediaTitle = new MediaTitle();
        this._title = this._mediaTitle.label;
        this._title.connect('style-changed', () => this._queueLayout());
        this._bluetooth = icon('bluetooth-symbolic', 12);
        this._bluetooth.visible = false;
        this._cpuDot = new St.Widget({style_class: 'ubuntu-island-cpu-dot', y_align: Clutter.ActorAlign.CENTER});
        this._media = row('ubuntu-island-pill-media');
        // Artwork style: the cover (sized in em, so it follows the text size
        // and display scale), the title and a static level indicator showing
        // the playback state. The playback icon style keeps the icon only.
        this._mediaArt = new St.Bin({style_class: 'ubuntu-island-pill-art', y_align: Clutter.ActorAlign.CENTER,
            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT, visible: false});
        this._mediaArtPlaceholder = icon('audio-x-generic-symbolic', 11);
        this._mediaArtPlaceholder.add_style_class_name('ubuntu-island-pill-music');
        this._mediaArt.set_child(this._mediaArtPlaceholder);
        this._mediaLevel = new St.BoxLayout({style_class: 'ubuntu-island-pill-level', y_align: Clutter.ActorAlign.CENTER,
            visible: false});
        this._levelBars = [0, 1, 2].map(i => {
            const bar = new St.Widget({style_class: `ubuntu-island-pill-level-bar ubuntu-island-pill-level-${i}`,
                y_align: Clutter.ActorAlign.END});
            this._mediaLevel.add_child(bar);
            return bar;
        });
        this._media.add_child(this._mediaArt);
        this._media.add_child(this._mediaIcon);
        this._media.add_child(this._mediaTitle.actor);
        this._media.add_child(this._mediaLevel);
        content.add_child(this._media);
        this._weather = new St.Icon({icon_size: 20});
        this._weather.visible = false;
        this._mediaIcon.add_style_class_name('ubuntu-island-pill-music');
        content.add_child(this._weather);
        this._network = new St.Widget({style_class: 'ubuntu-island-pill-network',
            layout_manager: new Clutter.BinLayout()});
        const transfers = row('ubuntu-island-pill-transfers');
        this._transfers = transfers;
        this._networkLayout = 'inline';
        transfers.x_expand = true;
        transfers.x_align = Clutter.ActorAlign.CENTER;
        transfers.y_align = Clutter.ActorAlign.CENTER;
        this._network.add_child(transfers);
        this._network.y_align = Clutter.ActorAlign.CENTER;
        this._down = label('↓ —', 'ubuntu-island-pill-rate', false);
        this._up = label('↑ —', 'ubuntu-island-pill-rate', false);
        for (const rate of [this._down, this._up])
            rate.connect('style-changed', () => { this._networkWidthKey = null; this._queueLayout(); });
        this._arrows = [];
        for (const [rate, color] of [[this._down, 'download'], [this._up, 'upload']]) {
            const item = row('ubuntu-island-pill-transfer');
            const direction = new St.Icon({icon_size: 14});
            direction.add_style_class_name(`ubuntu-island-pill-${color}`);
            this._arrows.push(direction);
            item.add_child(direction);
            item.add_child(rate);
            transfers.add_child(item);
        }
        this._network.visible = false;
        content.add_child(this._network);
        this._commute = row('ubuntu-island-pill-commute');
        const commuteIcon = icon('find-location-symbolic', 13);
        this._commute.add_child(commuteIcon);
        this._commuteValue = label('—', 'ubuntu-island-pill-rate', false);
        this._commute.add_child(this._commuteValue);
        this._commute.visible = false;
        content.add_child(this._commute);
        this._agents = row('ubuntu-island-pill-agents');
        const agentsIcon = icon(agentIcon, 13);
        this._agents.add_child(agentsIcon);
        this._agentsText = label('', 'ubuntu-island-pill-rate', false);
        this._agents.add_child(this._agentsText);
        this._agents.visible = false; content.add_child(this._agents);
        this._notifications = row('ubuntu-island-pill-notifications');
        const notificationsIcon = icon('preferences-system-notifications-symbolic', 13);
        this._notifications.add_child(notificationsIcon);
        this._notificationsText = label('', 'ubuntu-island-pill-rate', false);
        this._notifications.add_child(this._notificationsText);
        this._notifications.visible = false; content.add_child(this._notifications);
        this._dates = new NotchDates(this.actor);
        this._date = this._dates.actor;
        this._date.visible = false;
        content.add_child(this._date);
        this._time = label('', 'ubuntu-island-pill-time', false);
        this._time.hide(); content.add_child(this._time);
        this._time.set_text_direction(Clutter.TextDirection.LTR);
        this._event = new St.Button({style_class:'ubuntu-island-pill-event',can_focus:true,reactive:true});
        const eventFace = row('ubuntu-island-pill-event-face');
        const eventIcon = icon('x-office-calendar-symbolic',13);
        eventFace.add_child(eventIcon);
        this._eventText = label('','ubuntu-island-pill-date'); eventFace.add_child(this._eventText);
        this._event.set_child(eventFace); this._event.hide(); content.add_child(this._event);
        this._event.connect('clicked', () => onEvent?.());
        this._onChanged = onChanged;
        this.actor.connect('notify::mapped', () => {
            if (!this.actor.mapped) this._finishMotion();
            this._syncDateClock(); this._queueLayout();
        });
        this._date.connect('style-changed', () => this._queueLayout());
        this._time.connect('style-changed', () => this._queueLayout());
        this.actor.connect('destroy', () => {
            this._stopDateClock();
            if (this._peekTimer) GLib.Source.remove(this._peekTimer);
            this._peekTimer = 0;
            if (this._layoutIdle) GLib.Source.remove(this._layoutIdle);
            this._layoutIdle = 0;
            this._timeline?.stop();
            this._timeline = null;
        });
        this._connection = row('ubuntu-island-pill-connection');
        this._connection.y_align = Clutter.ActorAlign.CENTER;
        this._connectionIcon = icon('network-wireless-disabled-symbolic', 16);
        this._connection.add_child(this._connectionIcon);
        this._connection.visible = false;
        content.add_child(this._connection);
        content.add_child(this._cpuDot);
        content.add_child(this._bluetooth);
        // Fixed-size icons follow the text size; weather and connection icons
        // change size with their style and scale when they are set.
        this._scaledIcons = [[this._mediaIcon, 14], [this._mediaArtPlaceholder, 11], [this._bluetooth, 12], [this._peekIcon, 14],
            [commuteIcon, 13], [agentsIcon, 13],
            [notificationsIcon, 13], [eventIcon, 13]];
        this._items = {media: this._media, weather: this._weather, network: this._network,
            cpu: this._cpuDot, bluetooth: this._bluetooth, commute: this._commute, agents: this._agents, notifications: this._notifications, date: this._date, event:this._event, time:this._time};
        const groups = [...Object.values(this._items), this._connection];
        this._groups = groups;
        for (const group of groups) group.set_pivot_point(0.5, 0.5);
        // Labels whose text changes in place cross-fade from a ghost of the
        // old text while their item glides to its new width.
        this._morphLabels = new Map([[this._agentsText, this._agents], [this._notificationsText, this._notifications],
            [this._commuteValue, this._commute], [this._eventText, this._event], [this._title, this._media]]);
        // A leaving item still shows while it fades; size the notch without it.
        const shown = group => this._shown(group);
        this.actor._islandSettle = () => this._finishMotion();
        this.actor._islandGlide = () => this._startMotion();
        // The configured width is a minimum. Rate slots reserve the format's
        // widest templates; other groups keep their content-based sizing.
        this.actor._islandMinimumWidth = () => {
            if (!this.actor.mapped) return 0;
            this._fitNetwork();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const monitor = Main.layoutManager.primaryMonitor;
            const screenWidth = monitor?.width ?? 1000 * scale;
            // Trim already bounds the text by character count. Let it use the
            // available screen, regardless of whether an event is showing.
            // Only fit-to-title mode needs the extra notch growth cap.
            const maximum = this._mediaTitle.mode === 'fit'
                ? Math.min(600 * scale, screenWidth * 0.6) : screenWidth - 32 * scale;
            const titleMaximum = this._mediaTitle.mode === 'fixed' ? Infinity : 240 * scale;
            if (shown(this._event)) {
                const fixed = groups.filter(g => shown(g) && ![this._media,this._date,this._event].includes(g));
                const visibleCount = groups.filter(shown).length;
                const overhead = (26 + Math.max(0,visibleCount - 1) * 12 + this._iconSize(13) + 6 +
                    (shown(this._media) ? 6 : 0)) * scale + (shown(this._media) ? this._mediaChrome() : 0);
                let room = Math.max(0,maximum - overhead -
                    fixed.reduce((sum,g) => sum + g.get_preferred_width(-1)[1],0));
                if (shown(this._date)) {
                    this._dates.setBudget(Math.min(320 * scale,room * 0.55));
                    room = Math.max(0,room - this._date.get_preferred_width(-1)[1]);
                }
                const eventWidth = !this._eventText.visible ? 0 : Math.min(160 * scale,room * (this._title.visible ? 0.65 : 1),
                    this._eventText.clutter_text.get_preferred_width(-1)[1]);
                this._eventText.width = Math.max(0,Math.floor(eventWidth));
                if (shown(this._media)) this._mediaTitle.setBudget(Math.max(0,Math.min(titleMaximum,room - eventWidth)));
            } else {
                if (shown(this._date)) {
                    const fixed = groups.filter(g => shown(g) && ![this._media, this._date].includes(g));
                    const fixedWidth = fixed.reduce((sum, g) => sum + g.get_preferred_width(-1)[1], 0);
                    const room = (monitor?.width ?? 1000 * scale) * 0.85 - fixedWidth - (100 + fixed.length * 12) * scale;
                    this._dates.setBudget(Math.max(100 * scale, Math.min(320 * scale, room)));
                }
                const others = groups.filter(g => g !== this._media && shown(g));
                const otherWidth = others.reduce((sum, g) => sum + g.get_preferred_width(-1)[1], 0) +
                    (26 + 6 + others.length * 12) * scale + this._mediaChrome();
                if (shown(this._media)) this._mediaTitle.setBudget(Math.max(0, Math.min(titleMaximum, maximum - otherWidth)));
            }
            const visible = groups.filter(shown);
            return visible.reduce((sum, g) => sum + (g === this._media
                ? this._mediaChrome() + (this._title.visible ? 6 * scale + this._mediaTitle.desiredWidth : 0)
                : g.get_preferred_width(-1)[1]), 0)
                + (26 + Math.max(0, visible.length - 1) * 12) * scale;
        };
    }

    // Width of the media item's fixed parts (artwork, icon, level indicator)
    // and the spacing between them; the title adds its own width and spacing.
    _mediaChrome() {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const parts = [this._mediaArt, this._mediaIcon, this._mediaLevel].filter(part => part.visible);
        return parts.reduce((sum, part) => sum + part.get_preferred_width(-1)[1], 0) + Math.max(0, parts.length - 1) * 6 * scale;
    }

    // The decoded cover is shared with the media card; `accent` is its
    // derived colour for the level indicator (null keeps the theme colour).
    setArtwork(content, accent = null) {
        this._mediaArt.content = content ?? null;
        this._mediaArt.set_child(content ? null : this._mediaArtPlaceholder);
        if (content) this._mediaArt.add_style_class_name('ubuntu-island-pill-art-cover');
        else this._mediaArt.remove_style_class_name('ubuntu-island-pill-art-cover');
        for (const bar of this._levelBars) bar.set_style(accent ? `background-color: ${accent};` : null);
    }

    // Pango ellipsizes against the allocated width, including scaled fonts.
    // Text size: one font size on the notch, which its labels inherit in em
    // (stylesheet.css), and proportional icons. Rate slots re-measure on the
    // resulting style change.
    setTextScale(percent) {
        const factor = textScale(percent);
        if (factor === this._textScale && this._textScaleApplied) return;
        this._textScale = factor;
        this._textScaleApplied = true;
        this.actor.set_style(factor === 1 ? null : `font-size: ${Math.round(1000 * factor) / 100}pt;`);
        for (const [actor, size] of this._scaledIcons) actor.icon_size = this._iconSize(size);
        this._sizeArrows();
        this._weatherKind = null;
        this._networkWidthKey = null;
        this._queueLayout();
    }

    _iconSize(size) {
        return Math.round(size * this._textScale);
    }

    // Stacked rates use one smaller line each (stylesheet.css) and smaller arrows.
    _sizeArrows() {
        const size = this._iconSize(this._networkLayout === 'stacked' ? 9 : 14);
        for (const arrow of this._arrows) arrow.icon_size = size;
    }

    _setNetworkLayout(layout) {
        layout = layout === 'stacked' ? 'stacked' : 'inline';
        if (layout === this._networkLayout) return;
        this._networkLayout = layout;
        this._transfers.vertical = layout === 'stacked';
        if (layout === 'stacked') this._network.add_style_class_name('ubuntu-island-pill-network-stacked');
        else this._network.remove_style_class_name('ubuntu-island-pill-network-stacked');
        this._sizeArrows();
        this._networkWidthKey = null;
        this._queueLayout();
    }

    render({agents, showAgents = false, notifications = null, showNotifications = false, event = null, media, system, connection, offlineMode = 'icon', bluetooth, expanded, showMetrics, showTitle = true, mediaStyle = 'icon', showArtwork = true, weather, showWeather = false, showNetwork = false, units = 'celsius', order = [], arrowStyle = 'chevron', arrowAngle = 80, weatherStyle = 'colorful', commute, showCommute = false, titleMode = 'fixed', titleCharacters = 12, animations = true, showDate = false, dateOptions = {}, showTime = false, timeOptions = {}, cpuHideIdle = false, cpuThreshold = 50, networkLayout = 'inline'}) {
        const before = this._requestedItems();
        const previous = this._measureItems(before);
        this._expanded = expanded;
        this._timeOptions = timeOptions;
        this._setNetworkLayout(networkLayout);
        this._time.visible = showTime && !expanded;
        this._updateTime();
        this._event.visible = Boolean(event && !expanded);
        // Leaving items keep their last content while they fade out.
        if (event) {
            this._eventText.text = event.text || '';
            this._eventText.visible = Boolean(event.text);
            this._event.accessible_name = event.label || event.text || 'Upcoming event';
        }
        this._dateDay = todayDay();
        const dateKey = `${this._dateDay}:${showDate}:${expanded}:${JSON.stringify(dateOptions)}`;
        if (dateKey !== this._dateKey) {
            this._dateKey = dateKey;
            this._dates.render(showDate ? notchDates(this._dateDay, dateOptions) : [], expanded);
        }
        this._syncDateClock();
        const connectionState = connectionIndicator(connection, {order, mode: offlineMode,
            network: Boolean(showNetwork && showMetrics), weather: Boolean(showWeather && weather),
            commute: Boolean(showCommute && commute?.route)});
        this._connection.visible = connectionState.visible;
        const connectionIcon = connectionState.icon ?? 'network-wireless-disabled-symbolic';
        if (connectionIcon !== this._connectionKind) {
            this._connectionKind = connectionIcon;
            if (connectionIcon === 'unplug-symbolic') {
                const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('assets/notch/unplug-symbolic.svg');
                this._connectionIcon.gicon = new Gio.FileIcon({file});
            } else {
                this._connectionIcon.gicon = null;
                this._connectionIcon.icon_name = connectionIcon;
            }
        }
        this._connectionIcon.icon_size = this._iconSize(connectionState.edge ? 14 : 16);
        const available = Boolean(media?.available);
        this._media.visible = available;
        if (available) {
            const artworkStyle = mediaStyle === 'artwork', playing = media.status === 'Playing';
            this._mediaTitle.configure(String(media.title ?? ''), titleMode, titleCharacters, showTitle, expanded, animations);
            this._mediaIcon.icon_name = playing
                ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            this._mediaIcon.visible = !artworkStyle;
            this._mediaArt.visible = artworkStyle && showArtwork;
            this._mediaLevel.visible = artworkStyle;
            if (playing) this._mediaLevel.add_style_class_name('ubuntu-island-pill-level-playing');
            else this._mediaLevel.remove_style_class_name('ubuntu-island-pill-level-playing');
            this._mediaLevel.opacity = playing ? 255 : 150;
            // Layout changes that move the title glide like changed text.
            this._mediaKey = `${artworkStyle}:${artworkStyle && showArtwork}:${showTitle}`;
        }
        this._bluetooth.visible = Boolean(bluetooth?.available && bluetooth.devices.some(d => d.connected));
        this._cpuShown = cpuDotVisible(system?.cpu, {hideIdle: cpuHideIdle, threshold: cpuThreshold, shown: this._cpuShown});
        this._cpuDot.visible = Boolean(showMetrics && this._cpuShown);
        this._cpuDot.set_style_class_name(
            system?.cpu == null ? 'ubuntu-island-cpu-dot'
            : system.cpu < 50 ? 'ubuntu-island-cpu-dot ubuntu-island-dot-low'
            : system.cpu < 85 ? 'ubuntu-island-cpu-dot ubuntu-island-dot-mid'
            : 'ubuntu-island-cpu-dot ubuntu-island-dot-high');
        this._weather.visible = Boolean(!connectionState.visible && showWeather && weather?.data?.current &&
            !(connectionState.hideUnavailable && (weather.stale || weather.status === 'offline' || weather.status === 'unavailable')));
        this._notifications.visible = Boolean(showNotifications && notifications?.unseen);
        if (this._notifications.visible) this._notificationsText.text = String(notifications.unseen);
        const agentTotals = agentCounts(agents?.sessions);
        this._agents.visible = Boolean(showAgents && agents?.connected && (agentTotals.working || agentTotals.waiting || agentTotals.attention || agentTotals.finished));
        if (this._agents.visible) {
            this._agentsText.text = `${agentTotals.working}${agentTotals.waiting ? ` · ◷${agentTotals.waiting}` : ''}${agentTotals.attention ? ` · !${agentTotals.attention}` : agentTotals.finished && !agentTotals.working && !agentTotals.waiting ? ` · ✓${agentTotals.finished}` : ''}`;
            this._agents.accessible_name = agentSummary(agents?.sessions);
        }
        const current = weather?.data?.current;
        const kind = weatherSceneKind(current);
        const weatherKey = `${weatherStyle}:${kind}:${this._textScale}`;
        if (weatherKey !== this._weatherKind) {
            this._weatherKind = weatherKey;
            if (weatherStyle === 'minimal') {
                this._weather.gicon = null;
                this._weather.icon_name = weatherSymbol(kind);
                this._weather.icon_size = this._iconSize(14);
                this._weather.add_style_class_name('ubuntu-island-pill-weather');
            } else {
                this._weather.remove_style_class_name('ubuntu-island-pill-weather');
                this._weather.icon_size = this._iconSize(20);
                const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path(`assets/weather/notch/${kind}.svg`);
                this._weather.gicon = new Gio.FileIcon({file});
            }
        }
        const arrowKey = `${arrowStyle}:${arrowAngle}`;
        if (this._arrowStyle !== arrowKey) {
            this._arrowStyle = arrowKey;
            this._arrows.forEach((arrow, i) => {
                arrow.gicon = new Gio.BytesIcon({bytes: GLib.Bytes.new(new TextEncoder().encode(arrowSvg(arrowStyle, i ? 'up' : 'down', arrowAngle)))});
            });
        }
        this._setOpacity(this._weather, weather?.stale ? 140 : 255);
        this._network.visible = Boolean(!connectionState.visible && showNetwork && showMetrics && system &&
            !(connectionState.hideUnavailable && (connection === 'offline' || system.rxBytes == null || system.txBytes == null)));
        const commuteState = commuteIndicator(commute);
        this._commute.visible = !connectionState.visible && showCommute && commuteState.visible &&
            !(connectionState.hideUnavailable && (!commute.data || commuteState.stale));
        if (this._commute.visible) {
            this._commuteValue.text = commuteState.text;
            this._setOpacity(this._commute, commuteState.stale ? 160 : 255);
        }
        const arranged = notchOrder(order);
        const key = `${arranged.join(',')}:${connectionState.anchor ?? ''}`;
        if (key !== this._orderKey) {
            this._orderKey = key;
            const children = arranged.flatMap(id => id === connectionState.anchor
                ? [this._connection, this._items[id]] : [this._items[id]]);
            if (!connectionState.visible) children.push(this._connection);
            children.forEach((child, index) => this._content.set_child_at_index(child, index));
        }
        this._down.text = compactRate(system?.rxBytes);
        this._up.text = compactRate(system?.txBytes);
        const description = [expanded ? 'Close Ubuntu Island' : 'Open Ubuntu Island'];
        if (available && showTitle) description.push(String(media.title ?? ''));
        if (available && mediaStyle === 'artwork') description.push(media.status === 'Playing' ? 'Playing' : 'Paused');
        if (this._connection.visible) description.push(connectionState.description);
        if (this._weather.visible) description.push(`${weather.stale ? 'Stale weather: ' : ''}${current.condition}, ${temperature(current.temperature, units)}`);
        if (this._network.visible) description.push(`Download ${system.rx}, upload ${system.tx}`);
        if (this._commute.visible) description.push(commuteState.description);
        if (this._agents.visible) description.push(agentSummary(agents?.sessions));
        if (this._notifications.visible) description.push(`${notifications.unseen} new notification${notifications.unseen === 1 ? '' : 's'}`);
        if (this._date.visible) description.push(this._date.accessible_name);
        if (this._event.visible) description.push(this._event.accessible_name);
        this._description = description;
        this._updateDescription();
        this._moveItems(before, previous);
        return {connectionEdge: connectionState.edge};
    }

    _shown(group) {
        return group.visible && this._motion.get(group)?.to !== 0;
    }

    // Leaving items are kept visible only while they fade; hide them again
    // so render() states what it wants and changes can be compared.
    _requestedItems() {
        for (const [group, motion] of this._motion)
            if (motion.to === 0) group.visible = false;
        return new Set(this._groups.filter(group => group.visible));
    }

    _setOpacity(group, opacity) {
        this._baseOpacity.set(group, opacity);
        const motion = this._motion.get(group);
        group.opacity = Math.round(opacity * (motion ? motion.opacity : 1));
        const ghost = this._resize.get(group)?.ghost;
        if (ghost) ghost.opacity = Math.round(opacity * this._resize.get(group).ghostOpacity);
    }

    // Widths the shown items occupy on screen now (mid-glide, the width they
    // are passing through) and the text of labels that may change in place.
    // Read stored allocations only: measuring sizes or forcing a relayout in
    // the middle of render() can leave Clutter's size caches stale.
    _measureItems(shown) {
        if (!this.actor.mapped || this._expanded) return null;
        const widths = new Map();
        for (const group of shown)
            widths.set(group, this._resize.get(group)?.span ?? group.allocation.get_width());
        const texts = new Map();
        for (const label of this._morphLabels.keys()) {
            // A title shows through its clipped viewport.
            const viewport = label === this._title ? this._mediaTitle.actor.allocation.get_width() : Infinity;
            texts.set(label, {text: label.text, visible: label.visible,
                width: Math.min(label.allocation.get_width(), viewport)});
        }
        return {widths, texts, mediaKey: this._mediaKey};
    }

    // Appearing items fade in as their neighbours make room; disappearing
    // ones fade out as the gap closes, on the island's glide timing. Items
    // that stay but change text glide to the new width while the old text
    // fades out under the moving edge.
    _moveItems(before, previous) {
        let changed = false;
        for (const group of this._groups) {
            const wanted = group.visible;
            const motion = this._motion.get(group);
            if (motion?.to === 0) group.visible = true;
            if (wanted === before.has(group)) continue;
            this._dropResize(group);
            this._motion.set(group, {...(motion ?? (wanted
                ? {presence: 0, opacity: 0, scale: SHRUNK_SCALE}
                : {presence: 1, opacity: 1, scale: 1})), to: wanted ? 1 : 0});
            group.visible = true;
            changed = true;
        }
        if (previous) {
            for (const group of before) {
                if (!group.visible || this._motion.has(group)) continue;
                const from = previous.widths.get(group);
                const labels = [...this._morphLabels].filter(([label, owner]) => owner === group &&
                    previous.texts.get(label).visible && previous.texts.get(label).text &&
                    previous.texts.get(label).text !== label.text).map(([label]) => label);
                // Compare text, not sizes: measuring here, mid-restyle, can
                // leave Clutter's size caches stale (e.g. after the rates
                // layout switches). The glide reads the new width per frame.
                // A media layout change (style, artwork or title shown) glides
                // the same way, without a ghost.
                const relaid = group === this._media && previous.mediaKey && previous.mediaKey !== this._mediaKey;
                if (labels.length === 0 && !relaid) continue;
                const resize = this._resize.get(group) ?? {span: from, ghostOpacity: 0, labelOpacity: 1};
                if (labels.length) this._ghost(group, resize, labels[0], previous.texts.get(labels[0]));
                this._resize.set(group, resize);
                changed = true;
            }
        }
        if (changed) this._startMotion();
    }

    // Old text drawn over its replacement while it fades; ui/notch-layout.js
    // places it on the label and clips it to the item's region.
    _ghost(group, resize, label, previous) {
        if (resize.ghost) this._removeGhost(resize);
        const ghost = new St.Label({text: previous.text, style_class: label.style_class, reactive: false,
            clip_to_allocation: true, y_align: Clutter.ActorAlign.CENTER});
        // The label inherits its colour from its item; the ghost sits beside it.
        const color = label.get_theme_node().get_foreground_color();
        ghost.set_style(`color: rgba(${color.red}, ${color.green}, ${color.blue}, ${color.alpha / 255});`);
        this._layout.ghosts.set(ghost, {label, group, width: Math.max(1, previous.width)});
        this._content.add_child(ghost);
        // An interrupted change hands over whichever text was showing more.
        resize.ghostOpacity = Math.max(resize.ghostOpacity, resize.labelOpacity);
        resize.labelOpacity = 0;
        resize.ghost = ghost;
        resize.label = label;
        ghost.opacity = Math.round((this._baseOpacity.get(group) ?? 255) * resize.ghostOpacity);
        label.opacity = 0;
    }

    _removeGhost(resize) {
        this._layout.ghosts.delete(resize.ghost);
        resize.ghost.destroy();
        resize.ghost = null;
        if (resize.label) resize.label.opacity = 255;
        resize.label = null;
    }

    _dropResize(group) {
        const resize = this._resize.get(group);
        if (!resize) return;
        if (resize.ghost) this._removeGhost(resize);
        this._layout.span.delete(group);
        this._resize.delete(group);
    }

    _startMotion() {
        if (this._motion.size === 0 && this._resize.size === 0) return;
        const duration = this.actor._islandMotionMs?.() ?? 0;
        if (duration <= 0 || !this.actor.mapped) {
            this._finishMotion();
            return;
        }
        for (const motion of this._motion.values())
            motion.from = {presence: motion.presence, opacity: motion.opacity, scale: motion.scale};
        for (const resize of this._resize.values())
            resize.from = {span: resize.span, ghost: resize.ghostOpacity, label: resize.labelOpacity};
        if (!this._timeline) {
            this._timeline = new Clutter.Timeline({actor: this._content});
            this._timeline.connect('new-frame', () => this._stepMotion(this._timeline.get_progress()));
            this._timeline.connect('completed', () => this._finishMotion());
        }
        this._timeline.stop();
        this._timeline.duration = duration;
        this._stepMotion(0);
        this._timeline.start();
    }

    _stepMotion(t) {
        for (const [group, motion] of this._motion) {
            Object.assign(motion, itemFrame(motion.from, motion.to, t));
            this._layout.presence.set(group, motion.presence);
            group.opacity = Math.round((this._baseOpacity.get(group) ?? 255) * motion.opacity);
            group.scale_x = group.scale_y = motion.scale;
        }
        for (const [group, resize] of this._resize) {
            // Follow the item's current natural width: a title's budget can
            // settle after render().
            const width = group.get_preferred_width(-1)[1];
            resize.span = resize.from.span + (width - resize.from.span) * glideCurve(t);
            this._layout.span.set(group, resize.span);
            if (!resize.ghost) continue;
            const fade = crossfade(resize.from, t);
            resize.ghostOpacity = fade.ghost;
            resize.labelOpacity = fade.label;
            resize.ghost.opacity = Math.round((this._baseOpacity.get(group) ?? 255) * fade.ghost);
            resize.label.opacity = Math.round(255 * fade.label);
        }
        this._layout.layout_changed();
    }

    _finishMotion() {
        this._timeline?.stop();
        if (this._motion.size === 0 && this._resize.size === 0) return;
        for (const [group, motion] of this._motion) {
            if (motion.to === 0) group.visible = false;
            this._layout.presence.delete(group);
            group.opacity = this._baseOpacity.get(group) ?? 255;
            group.scale_x = group.scale_y = 1;
        }
        this._motion.clear();
        for (const group of [...this._resize.keys()]) this._dropResize(group);
        this._layout.layout_changed();
    }

    _queueLayout() {
        if (!this.actor.mapped || this._expanded || this._layoutIdle) return;
        // Font/scale changes settle after the first style notification. Dates
        // and bandwidth share one idle measurement, with no polling timer.
        this._layoutIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutIdle = 0;
            if (this.actor.mapped && !this._expanded) this._onChanged?.();
            return GLib.SOURCE_REMOVE;
        });
    }

    _fitNetwork() {
        if (!this._network.visible || this._expanded) return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const key = `${scale}:${this._networkLayout}`;
        if (key === this._networkWidthKey) return;
        this._networkWidthKey = key;
        [this._down, this._up].forEach(rate => {
            const layout = rate.clutter_text.get_layout().copy();
            layout.set_width(-1);
            // Include every unit's integer and decimal shape, even when a
            // different font makes G or K wider than M. Never measure traffic.
            let reference = 0;
            for (const template of ['888B', '888K', '8.8K', '8.8M', '888M', '8.8G', '888G']) {
                layout.set_text(template, -1);
                reference = Math.max(reference, layout.get_pixel_size()[0]);
            }
            // Exactly the widest value: the notch's regular item spacing then
            // separates it from the next indicator, with no extra padding.
            const width = Math.ceil(reference);
            if (rate.width !== width) rate.width = width;
        });
    }

    _syncDateClock() {
        if (!this.actor.mapped || !this._date.visible && !this._time.visible || this._expanded) {
            this._stopDateClock();
            return;
        }
        this._syncSeconds();
        if (this._dateClock) return;
        // Reuse GNOME's clock notifications, which also handle resume and clock
        // changes. Minute-only time and dates need no additional timer.
        this._dateClock = Main.panel.statusArea.dateMenu._clock;
        this._dateClockId = this._dateClock.connect('notify::clock', () => this._refreshDate());
        this._dateTimezoneId = this._dateClock.connect('notify::timezone', () => this._refreshDate());
        this._refreshDate();
    }

    _refreshDate() {
        this._updateTime();
        if (this._dateDay !== todayDay()) this._onChanged?.();
    }

    _updateTime() {
        if (!this.actor.mapped || !this._time.visible) return;
        const value = notchTime(new Date(), this._timeOptions);
        if (this._time.text === value) return;
        this._time.text = value;
        this._time.accessible_name = `Time ${value}`;
        this._updateDescription();
    }

    _updateDescription() {
        if (!this._description) return;
        this.actor.accessible_name = [...this._description, ...(this._peeking ? [this._peekText.accessible_name] : []),
            ...(this._time.visible ? [this._time.accessible_name] : [])].join('. ');
    }

    get peeking() {
        return Boolean(this._peeking);
    }

    peek({app, title, gicon}, duration, animations = true) {
        this._peekIcon.gicon = gicon ?? null;
        if (!gicon) this._peekIcon.icon_name = 'preferences-system-notifications-symbolic';
        this._peekText.text = title || app || 'Notification';
        this._peekText.accessible_name = `Notification from ${app || 'an app'}: ${this._peekText.text}`;
        this._peeking = true;
        this._updateDescription();
        this._fadePeek(true, animations);
        if (this._peekTimer) GLib.Source.remove(this._peekTimer);
        this._peekTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
            this._peekTimer = 0;
            this.endPeek(animations);
            return GLib.SOURCE_REMOVE;
        });
    }

    endPeek(animations = true) {
        if (this._peekTimer) GLib.Source.remove(this._peekTimer);
        this._peekTimer = 0;
        if (!this._peeking) return;
        this._peeking = false;
        this._updateDescription();
        this._fadePeek(false, animations);
    }

    _fadePeek(show, animations) {
        const duration = animations && this.actor.mapped ? 160 : 0;
        if (show) this._peek.show();
        this._content.ease({opacity: show ? 0 : 255, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._peek.ease({opacity: show ? 255 : 0, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: finished => { if (finished && !this._peeking) this._peek.hide(); }});
    }

    _syncSeconds() {
        const active = this.actor.mapped && !this._expanded && this._time.visible && this._timeOptions?.seconds;
        if (!active) {
            if (this._secondsTimer) GLib.Source.remove(this._secondsTimer);
            this._secondsTimer = 0;
        } else if (!this._secondsTimer) {
            this._secondsTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1005 - Date.now() % 1000, () => {
                this._secondsTimer = 0;
                this._refreshDate(); this._syncSeconds();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _stopDateClock() {
        if (this._secondsTimer) GLib.Source.remove(this._secondsTimer);
        this._secondsTimer = 0;
        if (this._dateClock) {
            this._dateClock.disconnect(this._dateClockId);
            this._dateClock.disconnect(this._dateTimezoneId);
        }
        this._dateClock = null;
        this._dateClockId = 0;
        this._dateTimezoneId = 0;
    }
}
