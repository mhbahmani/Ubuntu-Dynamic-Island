import St from 'gi://St';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Atk from 'gi://Atk';
import {label, row, column, icon, button, setEnabled} from './widgets.js';
import {SideArtLayout, PinLayout} from './media-art.js';
import {MAP_ATTRIBUTION, MAP_COPYRIGHT_URL} from '../services/route-map-model.js';

const ROUTE_DOTS = 18;
import {HoverTip} from './hover-tip.js';
import {openLocationSettings} from '../services/commute-location.js';
import {PROVIDERS, KEYLESS_PROVIDERS, PROVIDER_NAMES, PROVIDER_CREDITS, ROUTE_APPS, routeLink, routeTitle, point} from '../services/commute-model.js';

function textButton(text, action, primary = false) {
    const control = new St.Button({label: text, can_focus: true, reactive: true, track_hover: true,
        style_class: `ubuntu-island-commute-action${primary ? ' ubuntu-island-commute-primary' : ''}`});
    control.connect('clicked', action);
    return control;
}

export class CommuteView {
    constructor(section, actions, viewport) {
        this._relayout = () => actions.relayout?.();
        this.viewport = viewport;
        section.header.hide();
        // The page fills the card height, so the controls sit at the bottom and
        // the map spans the whole page.
        section.box.y_expand = section.content.y_expand = true;
        // Arrival-first face over the route's map, which fills the page and
        // stays faint under the text (services/route-map.js bakes it once per
        // route and page size). The pins are themed actors placed on the image.
        const stage = this.stage = new St.Widget({style_class: 'ubuntu-island-commute-stage', layout_manager: new SideArtLayout({aspect: 0}),
            x_expand: true, y_expand: true});
        // The extension waits for the size to settle before requesting a map.
        for (const property of ['width', 'height'])
            stage.connect(`notify::${property}`, () => actions.commuteMapResized?.());
        this.map = new St.Widget({style_class: 'ubuntu-island-commute-map', layout_manager: new PinLayout(),
            content_gravity: Clutter.ContentGravity.RESIZE_FILL, visible: false});
        // A straight dotted line from start to destination (the providers do
        // not return the road path), brightening toward the destination.
        this.routeDots = Array.from({length: ROUTE_DOTS}, () => {
            const dot = new St.Widget({style_class: 'ubuntu-island-commute-route-dot', visible: false});
            this.map.add_child(dot);
            return dot;
        });
        this.pins = [new St.Widget({style_class: 'ubuntu-island-commute-pin'}),
            new St.Widget({style_class: 'ubuntu-island-commute-pin ubuntu-island-commute-pin-to'})];
        this.mapLabels = [label('', 'ubuntu-island-commute-map-label'),
            label('', 'ubuntu-island-commute-map-label ubuntu-island-commute-map-label-to')];
        for (const actor of [...this.pins, ...this.mapLabels]) this.map.add_child(actor);
        this.map.connect('notify::width', () => this._placeRoute());
        stage.add_child(this.map);
        const content = this.main = column('ubuntu-island-commute');
        content.x_expand = content.y_expand = true;
        stage.add_child(content);
        section.content.add_child(stage);

        const heading = row('ubuntu-island-commute-heading');
        this.name = label('Add your first route', 'ubuntu-island-commute-title');
        this.name.x_expand = true;
        heading.add_child(this.name);
        this.refresh = button('view-refresh-symbolic', 'Refresh driving estimate',
            () => actions.commuteRefresh?.(), 15, 'ubuntu-island-commute-icon-button');
        heading.add_child(this.refresh);
        content.add_child(heading);

        const estimateBlock = column('ubuntu-island-commute-estimate-block');
        this.estimateBlock = estimateBlock;
        // The block takes the spare height and sits centred in it, so the gap
        // splits between the title and the controls instead of collecting
        // under the route; the controls stay at the bottom.
        estimateBlock.y_expand = true;
        estimateBlock.y_align = Clutter.ActorAlign.CENTER;
        estimateBlock.add_child(label('ARRIVE BY', 'ubuntu-island-commute-eyebrow'));
        this.arrival = label('—', 'ubuntu-island-commute-arrive');
        estimateBlock.add_child(this.arrival);
        const estimate = this.estimate = row('ubuntu-island-commute-estimate');
        this.eta = label('—', 'ubuntu-island-commute-eta');
        this.unit = label('min', 'ubuntu-island-commute-unit');
        this.distance = label('', 'ubuntu-island-commute-distance');
        for (const part of [this.eta, this.unit, this.distance]) {
            part.y_align = Clutter.ActorAlign.END;
            estimate.add_child(part);
        }
        estimateBlock.add_child(estimate);
        const routeRow = row('ubuntu-island-commute-route-row');
        this.journey = row('ubuntu-island-commute-journey');
        this.journey.y_align = Clutter.ActorAlign.CENTER;
        const stop = destination => new St.Widget({style_class: `ubuntu-island-commute-stop${destination ? ' ubuntu-island-commute-stop-to' : ''}`,
            y_align: Clutter.ActorAlign.CENTER});
        this.origin = label('Start', 'ubuntu-island-commute-origin');
        this.destination = label('Destination', 'ubuntu-island-commute-destination');
        const arrow = icon('go-next-symbolic', 10);
        arrow.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        arrow.add_style_class_name('ubuntu-island-commute-arrow');
        for (const part of [stop(false), this.origin, arrow, stop(true), this.destination]) this.journey.add_child(part);
        routeRow.add_child(this.journey);
        this.swap = button('object-flip-horizontal-symbolic', 'Reverse route', () => actions.commuteSwap?.(),
            15, 'ubuntu-island-commute-icon-button');
        this.swap.y_align = Clutter.ActorAlign.CENTER;
        routeRow.add_child(this.swap);
        estimateBlock.add_child(routeRow);
        content.add_child(estimateBlock);
        // The tile policy requires visible attribution on the map: its own
        // line at the map's bottom right, below the pins and above the controls.
        const creditRow = row('ubuntu-island-commute-credit-row');
        creditRow.add_child(new St.Widget({x_expand: true}));
        this.mapCredit = new St.Button({child: label(MAP_ATTRIBUTION, 'ubuntu-island-commute-map-credit-label', false),
            style_class: 'ubuntu-island-commute-map-credit', can_focus: true, reactive: true, track_hover: true,
            y_align: Clutter.ActorAlign.END, accessible_name: `${MAP_ATTRIBUTION}. Open copyright details`, visible: false});
        this.mapCredit.connect('clicked', () => Gio.AppInfo.launch_default_for_uri(MAP_COPYRIGHT_URL, null));
        creditRow.add_child(this.mapCredit);
        this.creditRow = creditRow;
        content.add_child(creditRow);

        const feedback = row('ubuntu-island-commute-feedback');
        this.feedback = feedback;
        this.statusIcon = icon('dialog-information-symbolic', 12);
        this.statusInfo = new St.Button({child: this.statusIcon, track_hover: true,
            style_class: 'ubuntu-island-commute-info', y_align: Clutter.ActorAlign.START});
        this.statusTip = new HoverTip(content);
        this.statusTip.addTarget(this.statusInfo, () => this.unverified ? 'Live traffic freshness not confirmed' : '');
        this.statusInfo.connect('clicked', () => this.statusInfo.grab_key_focus());
        feedback.add_child(this.statusInfo);
        const messages = column('ubuntu-island-commute-messages');
        this.messages = messages;
        messages.x_expand = true;
        this.status = label('', 'ubuntu-island-commute-status', false);
        this.status.clutter_text.line_wrap = true;
        this.status.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        messages.add_child(this.status);
        this.metadataDivider = label('·', 'ubuntu-island-commute-metadata');
        this.metadataDivider.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        messages.add_child(this.metadataDivider);
        this.freshness = label('', 'ubuntu-island-commute-metadata');
        messages.add_child(this.freshness);
        feedback.add_child(messages);
        // The status sits in the bottom row, beside the provider it came from.
        feedback.x_expand = true;
        feedback.y_align = Clutter.ActorAlign.CENTER;

        this.controls = row('ubuntu-island-commute-actions');
        this.configure = textButton('Add a route', () => actions.preferences?.('commute'), true);
        this.controls.add_child(this.configure);
        this.savedStart = textButton('Use saved start', () => actions.commuteUseSavedStart?.(), true);
        this.controls.add_child(this.savedStart);
        this.locationSettings = textButton('Location settings', () => openLocationSettings());
        this.savedStart.x_align = this.locationSettings.x_align = Clutter.ActorAlign.START;
        this.controls.add_child(this.locationSettings);
        const source = column('ubuntu-island-commute-source');
        this.provider = textButton('', () => this.showProviders(true));
        this.provider.set({x_align: Clutter.ActorAlign.START, y_expand: true});
        this.provider.add_style_class_name('ubuntu-island-commute-provider');
        // Matches Open route: same padding and type, label left, chevron right.
        const providerFace = row('ubuntu-island-commute-provider-face');
        this.providerLabel = label('Automatic', 'ubuntu-island-commute-provider-label');
        providerFace.add_child(this.providerLabel);
        const providerIcon = icon('pan-down-symbolic', 12);
        providerIcon.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        providerFace.add_child(providerIcon);
        this.provider.set_child(providerFace);
        source.add_child(this.provider);
        this.credit = label('', 'ubuntu-island-commute-credit', false);
        this.credit.x_expand = true;
        this.credit.clutter_text.line_wrap = true;
        this.credit.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this.creditLink = new St.Button({child: this.credit, reactive: true, can_focus: true, track_hover: true,
            style_class: 'ubuntu-island-commute-credit-link', x_expand: true});
        this.creditLink.connect('clicked', () => {
            const url = PROVIDER_CREDITS[this.state.data?.provider]?.url;
            if (url) Gio.AppInfo.launch_default_for_uri(url, null);
        });
        this.controls.add_child(source);
        this.controls.add_child(feedback);
        this.open = textButton('Open route', () => this._openRoute(), true);
        const openFace = row('ubuntu-island-commute-open-face');
        openFace.add_child(label('Open route', 'ubuntu-island-commute-open-label'));
        const openIcon = icon('go-next-symbolic', 12);
        openIcon.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        openFace.add_child(openIcon);
        this.open.set_child(openFace);
        this.controls.add_child(this.open);
        // Longer messages (errors, setup, location) get their own row above
        // the controls; the short freshness line sits beside the provider.
        this.statusRow = row('ubuntu-island-commute-status-row');
        content.add_child(this.statusRow);
        content.add_child(this.controls);
        for (const control of [source, this.open]) control.y_align = Clutter.ActorAlign.CENTER;
        this.providerPanel = column('ubuntu-island-commute-provider-panel');
        section.content.add_child(this.providerPanel);
        const providerHeading = row('ubuntu-island-commute-heading');
        this.providerBack = button('go-previous-symbolic', 'Back to route', () => this.showProviders(false),
            15, 'ubuntu-island-commute-icon-button');
        providerHeading.add_child(this.providerBack);
        providerHeading.add_child(label('ETA provider', 'ubuntu-island-track'));
        this.providerPanel.add_child(providerHeading);
        this.providerRows = new Map();
        for (const id of ['auto', ...PROVIDERS]) {
            const control = textButton('', () => {
                actions.commuteProvider?.(id);
                this.showProviders(false);
            });
            control.x_expand = true;
            control.add_style_class_name('ubuntu-island-commute-provider-choice');
            this.providerRows.set(id, control);
            this.providerPanel.add_child(control);
        }
        this.fallback = textButton('', () => actions.commuteFallback?.(!this.state.allowFallback));
        this.providerPanel.add_child(this.fallback);
        this.providerPanel.add_child(textButton('Set up API keys in Settings', () => actions.preferences?.('commute')));
        this.providerPanel.add_child(this.creditLink);
        this.providerPanel.hide();
        section.box.connect('notify::mapped', () => {
            if (!section.box.mapped) this.showProviders(false, false);
        });
        content.connect('style-changed', this._relayout);
        this.render({});
    }

    showProviders(show, focus = true) {
        this.main.visible = !show;
        this.providerPanel.visible = show;
        const adjustment = this.viewport.vadjustment;
        adjustment.value = adjustment.lower;
        this._relayout();
        if (focus) (show ? this.providerBack : this.provider).grab_key_focus();
    }

    _openRoute() {
        if (!this.open.reactive || !this.openUrl) return;
        Gio.AppInfo.launch_default_for_uri(this.openUrl, null);
    }

    // The page's logical size, which the map is drawn at, or null before layout.
    mapSize() {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = Math.round(this.stage.width / scale / 4) * 4, height = Math.round(this.stage.height / scale / 4) * 4;
        return width >= 64 && height >= 64 ? {width, height} : null;
    }

    fit(width) {
        // Use the card's available width; child minimums may already overflow it.
        width -= this.main.get_theme_node().get_horizontal_padding();
        const spacing = this.feedback.get_theme_node().get_length('spacing');
        const messageWidth = (this.status.visible ? this.status.get_preferred_width(-1)[1] : 0)
            + (this.freshness.visible ? this.freshness.get_preferred_width(-1)[1]
                + (this.status.visible ? this.metadataDivider.get_preferred_width(-1)[1]
                    + 2 * this.messages.get_theme_node().get_length('spacing') : 0) : 0);
        // The status shares the bottom row with the provider and Open route.
        const controlsSpacing = this.controls.get_theme_node().get_length('spacing');
        const neighbours = this.controls.vertical || this.feedback.get_parent() !== this.controls ? 0 : this.controls.get_children()
            .filter(child => child.visible && child !== this.feedback)
            .reduce((sum, child) => sum + child.get_preferred_width(-1)[1] + controlsSpacing, 0);
        const messageSpace = width - neighbours - this.feedback.get_theme_node().get_horizontal_padding()
            - this.statusInfo.get_preferred_width(-1)[1] - spacing;
        this.messages.vertical = messageWidth > messageSpace;
        this.metadataDivider.visible = this.status.visible && this.freshness.visible && !this.messages.vertical;
    }

    // The baked map from services/route-map.js, or null to hide it.
    renderMap(map) {
        this.mapState = map;
        this.map.content = map?.content ?? null;
        this.map.visible = this.mapCredit.visible = this.creditRow.visible = Boolean(map?.content) && Boolean(this.state?.route);
        this._placeRoute();
        this._relayout();
    }

    // Pins, labels and route dots on the map. A single point is the
    // destination (routes from the current location show nothing else).
    _placeRoute() {
        const points = this.mapState?.pins ?? [];
        const [start, end] = points.length > 1 ? points : [null, points[0] ?? null];
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        [start, end].forEach((point, i) => {
            this.pins[i]._islandFraction = point;
            this.pins[i].visible = Boolean(point);
            const tag = this.mapLabels[i];
            tag.text = i ? this.destination.text : this.origin.text;
            tag._islandFraction = point;
            tag._islandGap = 9 * scale;
            // Labels point away from the other place, but stay on the map's
            // visible (right-hand) part and inside its right edge.
            const other = i ? start : end;
            let anchor = point && other && other.x > point.x ? 'left' : 'right';
            const labelWidth = tag.get_preferred_width(-1)[1] / Math.max(1, this.map.width);
            if (point && anchor === 'left' && point.x - labelWidth < 0.52) anchor = 'right';
            if (point && anchor === 'right' && point.x + labelWidth > 0.97) anchor = 'left';
            tag._islandAnchor = anchor;
            tag.visible = Boolean(point && tag.text);
        });
        const steps = start && end ? Math.max(3, Math.min(ROUTE_DOTS,
            Math.round(Math.hypot((end.x - start.x) * 4, (end.y - start.y) * 3) * 12))) : 0;
        this.routeDots.forEach((dot, i) => {
            dot.visible = i < steps;
            if (!dot.visible) return;
            const t = (i + 1) / (steps + 1);
            dot._islandFraction = {x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t};
            dot.opacity = Math.round(90 + 165 * t);
        });
        this.map.queue_relayout();
    }

    render(state) {
        this.state = state;
        const {data, route} = state;
        const loading = state.status === 'loading';
        const locationFailure = String(state.errorCode ?? '').startsWith('location-');
        this.name.text = routeTitle(route);
        this.name.accessible_name = this.name.text;
        this.estimateBlock.visible = Boolean(route);
        this.map.visible = this.mapCredit.visible = this.creditRow.visible = Boolean(this.mapState?.content) && Boolean(route);
        this.eta.text = data ? `${Math.max(1, Math.round(data.seconds / 60))}` : '—';
        this.eta.accessible_name = data ? `${this.eta.text} minutes${state.stale ? ', saved estimate' : ''}` : 'No estimate available';
        this.unit.visible = Boolean(data);
        this.distance.text = data ? `drive · ${(data.meters / 1000).toFixed(1)} km` : '';
        this.distance.visible = this.estimate.visible = Boolean(data);
        this.arrival.text = data ? new Date(Date.now() + data.seconds * 1000)
            .toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : '—';
        this.arrival.accessible_name = data ? `Estimated arrival ${this.arrival.text}` : 'No estimated arrival';
        this.origin.text = route?.originMode === 'current' ? 'Current location' : route?.originName || 'Start';
        this.destination.text = route?.destinationName || 'Destination';
        this.origin.accessible_name = `From ${this.origin.text}`;
        if (this.mapState) this._placeRoute();
        this.destination.accessible_name = `To ${this.destination.text}`;

        const age = data ? Math.floor(Math.max(0, Date.now() - data.updatedAt) / 60000) : 0;
        const traffic = data?.traffic ? (data.provider === 'mapbox' ? 'Traffic-aware estimate' : 'Live traffic')
            : data?.trafficUnverified ? 'Traffic unverified' : 'No live traffic';
        this.status.text = loading ? 'Updating driving estimate…'
            : state.error ? `${state.stale ? 'Saved estimate · ' : ''}${state.error}`
            : data ? traffic
            : route ? 'Your driving estimate will appear here.' : 'Choose your start and destination in Settings.';
        if (locationFailure) this.status.text = state.errorCode === 'location-disabled'
            ? 'Location Services are off.' : 'Location unavailable. Select a start in Settings.';
        this.unverified = Boolean(data?.trafficUnverified && !loading && !state.error && !locationFailure);
        this.status.visible = !this.unverified;
        this.statusInfo.reactive = this.statusInfo.can_focus = this.unverified;
        this.statusInfo.accessible_name = this.unverified ? 'Live traffic freshness not confirmed' : '';
        if (!this.unverified) this.statusInfo.accessible_description = '';
        this.statusInfo.accessible_role = this.unverified ? Atk.Role.PUSH_BUTTON : Atk.Role.REDUNDANT_OBJECT;
        this.statusTip.refresh();
        this.freshness.text = [state.sample ? 'Sample' : '', state.stale && !state.error ? 'Saved estimate' : '',
            data ? age === 0 ? 'Updated just now' : `Updated ${age} min ago` : '',
            data?.fallback ? 'Backup source' : ''].filter(Boolean).join(' · ');
        this.freshness.visible = Boolean(this.freshness.text);
        this.status.accessible_name = [data?.trafficUnverified && !state.error && !loading
            ? 'Traffic freshness unverified' : this.status.text, this.freshness.text].filter(Boolean).join('. ');
        this.statusIcon.icon_name = state.error || state.stale || this.unverified ? 'dialog-warning-symbolic'
            : loading ? 'view-refresh-symbolic' : 'dialog-information-symbolic';
        this.statusIcon.set_style_class_name(`ubuntu-island-commute-status-icon${state.error || state.stale ? ' ubuntu-island-commute-warning' : ''}`);
        this.statusIcon.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        this.feedback.set_style_class_name(`ubuntu-island-commute-feedback${state.error || state.stale
            ? ' ubuntu-island-commute-feedback-warning' : loading ? ' ubuntu-island-commute-feedback-loading'
                : data?.traffic ? ' ubuntu-island-commute-feedback-live' : data ? ' ubuntu-island-commute-feedback-estimate' : ''}`);
        this.savedStart.visible = locationFailure && Boolean(point(route?.origin));
        this.locationSettings.visible = locationFailure;
        this.controls.vertical = locationFailure;
        // Routine freshness rides beside the provider; anything longer moves up.
        const ownRow = Boolean(loading || state.error || locationFailure || !data);
        const home = ownRow ? this.statusRow : this.controls;
        if (this.feedback.get_parent() !== home) {
            this.feedback.get_parent()?.remove_child(this.feedback);
            if (ownRow) home.add_child(this.feedback);
            else home.insert_child_below(this.feedback, this.open);
        }
        this.statusRow.visible = ownRow;
        this.open.visible = Boolean(route) && !locationFailure;
        this.swap.visible = Boolean(route) && !locationFailure;
        this.configure.visible = !route;
        this.refresh.visible = Boolean(route);
        const preferred = state.preferred ?? 'auto';
        const providerName = id => id === 'auto' ? 'Automatic' : PROVIDER_NAMES[id] ?? id;
        const actual = data ? providerName(data.provider) : '';
        this.providerLabel.text = preferred === 'auto' ? `Auto${actual ? ` · ${actual}` : ''}`
            : actual && data.provider !== preferred ? `${providerName(preferred)} → ${actual}` : providerName(preferred);
        this.provider.accessible_name = `Choose ETA provider. Preferred: ${providerName(preferred)}${actual ? `. Estimate from ${actual}` : ''}`;
        this.provider.visible = Boolean(route);
        for (const [id, control] of this.providerRows) {
            const available = id === 'auto' || (state.availableProviders ?? KEYLESS_PROVIDERS).includes(id);
            control.label = `${id === preferred ? '✓ ' : ''}${providerName(id)}${available ? '' : ' · API key required'}`;
            control.child.ellipsize = Pango.EllipsizeMode.END;
            control.child.x_align = Clutter.ActorAlign.START;
            control.accessible_name = `${providerName(id)}${id === preferred ? ', selected' : ''}${available ? '' : ', API key required'}`;
            if (id === preferred) control.add_style_pseudo_class('checked');
            else control.remove_style_pseudo_class('checked');
            if (id === preferred) control.add_accessible_state(Atk.StateType.SELECTED);
            else control.remove_accessible_state(Atk.StateType.SELECTED);
            setEnabled(control, available);
        }
        this.fallback.label = `Backup providers: ${state.allowFallback !== false ? 'On' : 'Off'}`;
        this.fallback.accessible_name = `${this.fallback.label}. ${state.allowFallback !== false ? 'Disable to use only the selected provider' : 'Enable automatic fallback if the selected provider fails'}`;
        this.credit.text = PROVIDER_CREDITS[data?.provider]?.text || '';
        this.creditLink.visible = Boolean(this.credit.text);
        this.creditLink.accessible_name = `${this.credit.text}. Open attribution details`;
        this.credit.accessible_name = this.credit.text;
        this.refresh.accessible_name = loading ? 'Updating driving estimate' : 'Refresh driving estimate';
        setEnabled(this.refresh, Boolean(route) && !loading);
        setEnabled(this.swap, route?.originMode === 'fixed');
        this.openUrl = routeLink(state.openWith, route?.originMode === 'fixed' ? route.origin : data?.origin, route?.destination);
        setEnabled(this.open, Boolean(this.openUrl) && !locationFailure);
        this.open.accessible_name = this.openUrl ? `Open route in ${ROUTE_APPS[state.openWith] ?? ROUTE_APPS.google}, from ${this.origin.text} to ${this.destination.text}`
            : 'Route endpoints unavailable';
        this._relayout();
    }
}
