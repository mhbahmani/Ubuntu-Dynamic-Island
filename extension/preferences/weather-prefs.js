import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import {WeatherHttp} from '../services/weather-http.js';
import {parseLocation, placeName, formatCoordinates, locationTitle} from '../services/weather-model.js';

const SEARCH_DELAY_MS = 350;
const RESULTS = 6;

function toast(window, title) {
    if (typeof window.add_toast === 'function') window.add_toast(new Adw.Toast({title, timeout: 3}));
}
function choice(settings, key, title, subtitle, values, names) {
    const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(names),
        selected: Math.max(0, values.indexOf(settings.get_string(key)))});
    row.connect('notify::selected', () => settings.set_string(key, values[row.selected]));
    const id = settings.connect(`changed::${key}`, () => {
        const index = Math.max(0, values.indexOf(settings.get_string(key)));
        if (row.selected !== index) row.selected = index;
    });
    row.connect('destroy', () => settings.disconnect(id));
    return row;
}

// Compact two-line result; short coordinates tell same-named places apart.
function resultRow(location) {
    const {title, subtitle} = locationTitle(location);
    const short = `${Math.abs(location.latitude).toFixed(2)}° ${location.latitude < 0 ? 'S' : 'N'}, ` +
        `${Math.abs(location.longitude).toFixed(2)}° ${location.longitude < 0 ? 'W' : 'E'}`;
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 0, valign: Gtk.Align.CENTER,
        margin_top: 6, margin_bottom: 6, margin_start: 10, margin_end: 10});
    box.append(new Gtk.Label({label: title, xalign: 0, ellipsize: Pango.EllipsizeMode.END}));
    box.append(new Gtk.Label({label: [subtitle, short].filter(Boolean).join(' · '), xalign: 0, ellipsize: Pango.EllipsizeMode.END, css_classes: ['caption', 'dim-label']}));
    const row = new Gtk.ListBoxRow({child: box, activatable: true});
    row.tooltip_text = `${formatCoordinates(location.latitude, location.longitude)} · ${location.timezone}`;
    row.update_property([Gtk.AccessibleProperty.LABEL], [`${location.place}, ${short}`]);
    return row;
}

// City search as you type, with results in a dropdown under the field. The
// popover never takes focus: the entry keeps typing, Up/Down move through the
// results, Enter picks one and Escape closes the list.
function citySearch(settings, window, http) {
    const entry = new Adw.EntryRow({title: 'Search for a city (English or Persian)'});
    entry.add_prefix(new Gtk.Image({icon_name: 'system-search-symbolic'}));
    const spinner = new Gtk.Spinner({valign: Gtk.Align.CENTER, visible: false});
    entry.add_suffix(spinner);
    const list = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.SINGLE});
    const status = new Gtk.Label({wrap: true, xalign: 0, margin_start: 12, margin_end: 12, margin_top: 10, margin_bottom: 10,
        css_classes: ['dim-label']});
    const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    content.append(status);
    content.append(new Gtk.ScrolledWindow({child: list, propagate_natural_height: true, max_content_height: 320,
        hscrollbar_policy: Gtk.PolicyType.NEVER}));
    const popover = new Gtk.Popover({child: content, autohide: false, has_arrow: false, position: Gtk.PositionType.BOTTOM,
        can_focus: false});
    popover.set_parent(entry);
    let generation = 0, timer = 0, places = [], quiet = false;

    const show = () => {
        popover.set_size_request(Math.max(280, entry.get_width() - 24), -1);
        if (!popover.visible) popover.popup();
    };
    const hide = () => { if (popover.visible) popover.popdown(); };
    const setStatus = text => { status.label = text; status.visible = Boolean(text); };
    const clearResults = () => {
        for (let row = list.get_first_child(); row; row = list.get_first_child()) list.remove(row);
        places = [];
    };
    const choose = index => {
        const location = places[index];
        if (!location) return;
        settings.set_string('weather-location', JSON.stringify(location));
        ++generation;
        http.cancel();
        clearResults();
        hide();
        quiet = true;
        entry.text = '';
        quiet = false;
        toast(window, `Weather location set to ${locationTitle(location).title}`);
    };
    const search = async query => {
        const token = ++generation;
        http.cancel();
        spinner.visible = true;
        spinner.start();
        try {
            const body = await http.get(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=${RESULTS}&language=en&format=json`);
            if (token !== generation) return;
            clearResults();
            for (const place of (body.results ?? []).slice(0, RESULTS)) {
                const location = parseLocation({...place, name: placeName(place.name, place.admin1, place.country)});
                // Geocoders list a city and its county separately; keep one.
                if (!location || places.some(other => other.place === location.place &&
                    Math.abs(other.latitude - location.latitude) < .1 && Math.abs(other.longitude - location.longitude) < .1)) continue;
                list.append(resultRow(location));
                places.push(location);
            }
            setStatus(places.length ? '' : 'No matching city. Check the spelling, or enter coordinates below.');
            show();
        } catch {
            if (token !== generation) return;
            clearResults();
            setStatus('Search is unavailable right now. Try again, or enter coordinates below.');
            show();
        } finally {
            if (token === generation) { spinner.stop(); spinner.visible = false; }
        }
    };
    list.connect('row-activated', (_list, row) => choose(row.get_index()));
    entry.connect('changed', () => {
        if (quiet) return;
        if (timer) GLib.Source.remove(timer);
        timer = 0;
        const query = entry.text.trim();
        if (query.length < 2) {
            ++generation;
            http.cancel();
            spinner.stop();
            spinner.visible = false;
            clearResults();
            hide();
            return;
        }
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DELAY_MS, () => {
            timer = 0;
            search(query);
            return GLib.SOURCE_REMOVE;
        });
    });
    const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
    keys.connect('key-pressed', (_controller, keyval) => {
        if (!popover.visible) return false;
        const selected = list.get_selected_row()?.get_index() ?? -1;
        if (keyval === 0xff54 || keyval === 0xff52) { // Down, Up
            const next = Math.max(0, Math.min(places.length - 1, selected + (keyval === 0xff54 ? 1 : -1)));
            const row = list.get_row_at_index(next);
            if (row) list.select_row(row);
            return true;
        }
        if (keyval === 0xff0d || keyval === 0xff8d) { choose(Math.max(0, selected)); return true; } // Enter
        if (keyval === 0xff1b) { hide(); return true; } // Escape
        return false;
    });
    entry.add_controller(keys);
    const focus = new Gtk.EventControllerFocus();
    // Leave time for a click on a result to land before closing the list.
    focus.connect('leave', () => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
        if (!entry.has_focus && !entry.get_focus_child()) hide();
        return GLib.SOURCE_REMOVE;
    }));
    entry.add_controller(focus);
    entry.connect('destroy', () => {
        ++generation;
        if (timer) GLib.Source.remove(timer);
        timer = 0;
        popover.unparent();
    });
    return entry;
}

function coordinates(settings, window) {
    const expander = new Adw.ExpanderRow({title: 'Use coordinates instead',
        subtitle: 'For places search cannot find. Example: 35.6892, 51.3890, Asia/Tehran'});
    const manual = new Adw.EntryRow({title: 'Latitude, longitude, time zone', show_apply_button: true});
    manual.connect('changed', () => manual.remove_css_class('error'));
    manual.connect('apply', () => {
        const parts = manual.text.split(',').map(part => part.trim());
        const location = parts.length === 3 ? parseLocation({latitude: parts[0], longitude: parts[1], timezone: parts[2]}) : null;
        if (!location) {
            manual.add_css_class('error');
            toast(window, 'Use latitude, longitude and an IANA time zone, separated by commas');
            return;
        }
        settings.set_string('weather-location', JSON.stringify(location));
        manual.text = '';
        expander.expanded = false;
        toast(window, 'Weather location saved');
    });
    expander.add_row(manual);
    return expander;
}

export function weatherPreferences(settings, window) {
    const http = new WeatherHttp();
    const general = new Adw.PreferencesGroup({title: 'Weather',
        description: 'Weather updates only while the Weather tab or its notch icon is visible.'});
    const enabled = new Adw.SwitchRow({title: 'Enable Weather', subtitle: 'Applies after disabling and re-enabling the extension'});
    settings.bind('enable-weather', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
    general.add(enabled);

    const place = new Adw.PreferencesGroup({title: 'Location',
        description: 'The location’s coordinates are sent to the weather services you use.'});
    const current = new Adw.ActionRow({use_markup: false});
    current.add_prefix(new Gtk.Image({icon_name: 'mark-location-symbolic'}));
    const sync = () => {
        const location = parseLocation(settings.get_string('weather-location'));
        current.title = location ? locationTitle(location).title : 'No location yet';
        current.subtitle = location
            ? `${location.place ? `${location.place} · ` : ''}${formatCoordinates(location.latitude, location.longitude)} · ${location.timezone}`
            : 'Search for a city below';
    };
    sync();
    const locationId = settings.connect('changed::weather-location', sync);
    place.add(current);
    place.add(citySearch(settings, window, http));
    const name = new Adw.EntryRow({title: 'Display name (optional), e.g. Home'});
    settings.bind('weather-display-name', name, 'text', Gio.SettingsBindFlags.DEFAULT);
    place.add(name);
    place.add(coordinates(settings, window));

    const display = new Adw.PreferencesGroup({title: 'Display and data'});
    display.add(choice(settings, 'weather-units', 'Temperature units', '', ['celsius', 'fahrenheit'], ['Celsius', 'Fahrenheit']));
    display.add(choice(settings, 'weather-motion', 'Sky motion', 'Moving clouds, rain, snow and night sky effects',
        ['off', 'subtle', 'live'], ['Off', 'A few seconds when opened', 'While visible']));
    display.add(choice(settings, 'weather-provider', 'Preferred source', 'Others are tried automatically if it fails',
        ['open-meteo', 'met', 'wttr'], ['Open-Meteo', 'MET Norway', 'wttr.in']));

    window.connect('close-request', () => { http.cancel(); settings.disconnect(locationId); return false; });
    return [general, place, display];
}
