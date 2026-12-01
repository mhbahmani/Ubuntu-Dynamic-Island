import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import {WeatherScene} from './weather-scene.js';
import {label, row, column, button, setEnabled, notchToggle} from './widgets.js';
import {temperature, shortTemperature, parseLocation, localTime, locationTitle, weatherSceneKind} from '../services/weather-model.js';

const ASSETS = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('assets');
const dropIcon = new Gio.FileIcon({file: ASSETS.resolve_relative_path('icons/hicolor/scalable/actions/ubuntu-island-drop-symbolic.svg')});
const conditionIcons = new Map();
const conditionIcon = kind => {
    if (!conditionIcons.has(kind))
        conditionIcons.set(kind, new Gio.FileIcon({file: ASSETS.resolve_relative_path(`weather/notch/${kind}.svg`)}));
    return conditionIcons.get(kind);
};
const CREDITS = {wttr: 'wttr.in / WWO', met: 'MET Norway · CC BY 4.0', 'open-meteo': 'Open-Meteo · CC BY 4.0'};
// Precipitation chances below this are noise in a five-hour glance.
const RAIN_THRESHOLD = 20;
const HOURS = 5;

function glyph(gicon, size, css) {
    return new St.Icon({gicon, icon_size: size, style_class: css, y_align: Clutter.ActorAlign.CENTER});
}
function stat(icon, css) {
    const box = row('ubuntu-island-weather-stat');
    box.add_child(icon);
    box._label = label('', css, false);
    box.add_child(box._label);
    return box;
}

// Weather tab: a realistic sky behind a header, the current conditions, the
// next hours and the data source. Data comes from WeatherService snapshots.
export class WeatherView {
    constructor(section, settings, actions) {
        this.settings = settings;
        this.actions = actions;
        section.header.hide();
        section.box.set_style_class_name('ubuntu-island-weather-section');
        section.content.set_style_class_name('ubuntu-island-weather-section');
        this.surface = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true,
            style_class: 'ubuntu-island-weather-surface', clip_to_allocation: true});
        this.scene = new WeatherScene(settings);
        this.surface.add_child(this.scene.actor);
        const content = column('ubuntu-island-weather-content');
        content.x_expand = true;
        content.y_expand = true;
        content.y_align = Clutter.ActorAlign.START;
        this.surface.add_child(content);
        section.content.add_child(this.surface);

        const heading = row('ubuntu-island-weather-heading');
        heading.add_child(new St.Icon({icon_name: 'mark-location-symbolic', icon_size: 13,
            style_class: 'ubuntu-island-weather-pin', y_align: Clutter.ActorAlign.CENTER}));
        this.title = label('', 'ubuntu-island-weather-location');
        heading.add_child(this.title);
        this.subtitle = label('', 'ubuntu-island-weather-place');
        this.subtitle.x_expand = true;
        heading.add_child(this.subtitle);
        heading.add_child(notchToggle(settings, 'pill-show-weather', 'weather'));
        this.refresh = button('view-refresh-symbolic', 'Refresh weather', () => actions.weatherRefresh?.(), 14, 'ubuntu-island-weather-action');
        heading.add_child(this.refresh);
        content.add_child(heading);

        const hero = row('ubuntu-island-weather-hero');
        this.current = label('—', 'ubuntu-island-weather-temperature', false);
        hero.add_child(this.current);
        const summary = column('ubuntu-island-weather-summary');
        summary.x_expand = true;
        summary.y_align = Clutter.ActorAlign.CENTER;
        this.condition = label('', 'ubuntu-island-weather-condition');
        summary.add_child(this.condition);
        this.feels = label('', 'ubuntu-island-weather-secondary');
        summary.add_child(this.feels);
        this.stats = row('ubuntu-island-weather-stats');
        this.wind = stat(new St.Icon({icon_name: 'weather-windy-symbolic', icon_size: 12, style_class: 'ubuntu-island-weather-glyph'}), 'ubuntu-island-weather-secondary');
        this.humidity = stat(glyph(dropIcon, 11, 'ubuntu-island-weather-glyph'), 'ubuntu-island-weather-secondary');
        this.stats.add_child(this.wind);
        this.stats.add_child(this.humidity);
        summary.add_child(this.stats);
        this.choose = new St.Button({label: 'Choose location…', style_class: 'ubuntu-island-weather-choose',
            can_focus: true, reactive: true, track_hover: true, x_align: Clutter.ActorAlign.START});
        this.choose.connect('clicked', () => actions.preferences?.('weather'));
        summary.add_child(this.choose);
        hero.add_child(summary);
        content.add_child(hero);

        this.divider = new St.Widget({style_class: 'ubuntu-island-weather-divider'});
        content.add_child(this.divider);
        this.forecast = row('ubuntu-island-weather-forecast');
        this.hours = Array.from({length: HOURS}, () => {
            const cell = column('ubuntu-island-weather-hour');
            cell.x_expand = true;
            cell._time = label('', 'ubuntu-island-weather-hour-time', false);
            cell._icon = new St.Icon({icon_size: 22, style_class: 'ubuntu-island-weather-hour-icon'});
            cell._temperature = label('', 'ubuntu-island-weather-hour-temp', false);
            cell._rain = row('ubuntu-island-weather-rain');
            cell._rain.add_child(glyph(dropIcon, 8, 'ubuntu-island-weather-rain-glyph'));
            cell._rainText = label('', 'ubuntu-island-weather-rain-text', false);
            cell._rain.add_child(cell._rainText);
            for (const item of [cell._time, cell._icon, cell._temperature, cell._rain]) {
                item.x_align = Clutter.ActorAlign.CENTER;
                cell.add_child(item);
            }
            this.forecast.add_child(cell);
            return cell;
        });
        content.add_child(this.forecast);
        const footer = row('ubuntu-island-weather-footer');
        this.status = label('', 'ubuntu-island-weather-credit');
        this.status.x_expand = true;
        footer.add_child(this.status);
        this.source = label('', 'ubuntu-island-weather-credit');
        footer.add_child(this.source);
        content.add_child(footer);
        this.nameId = settings.connect('changed::weather-display-name', () => this.render(this.state ?? {status: 'unconfigured'}));
        this.surface.connect('destroy', () => settings.disconnect(this.nameId));
        this.render({status: 'unconfigured'});
    }
    setViewport(viewport) {
        this.scene.setViewport(viewport);
        const fit = () => { if (viewport.width > 0) this.surface.width = viewport.width; };
        viewport.connectObject('notify::width', fit, this.surface);
    }
    render(state) {
        this.state = state;
        const location = parseLocation(this.settings.get_string('weather-location'));
        const unit = this.settings.get_string('weather-units');
        const data = state.data;
        const current = data?.current;
        // Same place and day, same sky; a new day or location rearranges it.
        this.scene.setCondition(current, location
            ? `${location.latitude.toFixed(2)},${location.longitude.toFixed(2)}:${localTime(location.timezone).slice(0, 10)}` : '');
        const place = locationTitle(location, this.settings.get_string('weather-display-name'));
        this.title.text = place.title;
        this.subtitle.text = place.subtitle;
        this.subtitle.visible = Boolean(place.subtitle);
        this.title.accessible_name = `${place.description}, forecast times in ${location?.timezone ?? 'local time'}`;
        this.current.text = data ? shortTemperature(current.temperature, unit) : '—';
        this.current.accessible_name = data ? temperature(current.temperature, unit) : 'No temperature';
        this.condition.text = current?.condition ?? (location ? 'Waiting for weather' : 'Your weather, at a glance');
        const range = Number.isFinite(current?.high) && Number.isFinite(current?.low)
            ? ` · H ${shortTemperature(current.high, unit)} L ${shortTemperature(current.low, unit)}` : '';
        this.feels.text = data ? `Feels like ${shortTemperature(current.feelsLike, unit)}${range}` : location ? '' : 'Pick a city to see the forecast';
        this.feels.visible = Boolean(this.feels.text);
        this.feels.accessible_name = data ? `Feels like ${temperature(current.feelsLike, unit)}${range ? `, high ${temperature(current.high, unit)}, low ${temperature(current.low, unit)}` : ''}` : this.feels.text;
        this.stats.visible = Boolean(data);
        if (data) {
            this.wind._label.text = current.wind === null ? '—' : `${Math.round(current.wind)} km/h`;
            this.wind.accessible_name = `Wind ${this.wind._label.text}`;
            this.humidity._label.text = current.humidity === null ? '—' : `${current.humidity}%`;
            this.humidity.accessible_name = `Humidity ${this.humidity._label.text}`;
        }
        this.choose.visible = !location;
        const now = location ? localTime(location.timezone) : '';
        const upcoming = data?.hourly.filter(h => h.time > now) ?? [];
        const columns = data ? [{now: true, time: now, temperature: current.temperature, rain: current.rain,
            kind: weatherSceneKind(current)}, ...upcoming].slice(0, HOURS) : [];
        this.divider.visible = this.forecast.visible = columns.length > 0;
        this.hours.forEach((actor, i) => {
            const hour = columns[i];
            actor.visible = Boolean(hour);
            if (!hour) return;
            actor._time.text = hour.now ? 'Now' : hour.time.slice(11, 13);
            actor._icon.gicon = hour.kind ? conditionIcon(hour.kind) : null;
            actor._icon.opacity = hour.kind ? 255 : 0;
            actor._temperature.text = shortTemperature(hour.temperature, unit);
            const rain = Number.isFinite(hour.rain) && hour.rain >= RAIN_THRESHOLD;
            actor._rainText.text = rain ? `${hour.rain}%` : '';
            actor._rain.opacity = rain ? 255 : 0;
            actor.accessible_name = `${hour.now ? 'Now' : hour.time.slice(11)}: ${temperature(hour.temperature, unit)}` +
                (Number.isFinite(hour.rain) ? `, ${hour.rain}% chance of precipitation` : '');
        });
        const age = data ? Math.max(0, Math.floor((Date.now() - data.updatedAt) / 60000)) : 0;
        this.status.text = state.status === 'loading' ? `Refreshing…${state.stale ? ' · Previous data' : ''}`
            : state.error ? `${state.stale ? 'Stale · ' : ''}${state.error}`
            : data ? `${state.stale ? 'Stale · ' : ''}${age < 1 ? 'Updated just now' : `Updated ${age} min ago`}${upcoming.length ? '' : ' · Forecast unavailable'}` : '';
        this.status.accessible_name = this.status.text;
        this.source.text = data ? CREDITS[data.provider] ?? '' : '';
        setEnabled(this.refresh, Boolean(location) && state.status !== 'loading');
    }
}
