// Provider-independent weather data; temperatures in Celsius, wind in km/h.
export const FRESH_MS = 20 * 60 * 1000;
export const PROVIDERS = ['open-meteo', 'met', 'wttr'];
export function number(value) {
    return value === null || value === undefined || value === '' || typeof value === 'boolean'
        ? null : Number.isFinite(Number(value)) ? Number(value) : null;
}
export function parseLocation(value) {
    try {
        const p = typeof value === 'string' ? JSON.parse(value) : value;
        if (!p || number(p.latitude) === null || number(p.longitude) === null ||
            Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180 || !p.timezone) return null;
        new Intl.DateTimeFormat('en', {timeZone: p.timezone}).format();
        const place = String(p.name ?? '').trim().slice(0, 100);
        return {latitude: Number(p.latitude), longitude: Number(p.longitude),
            timezone: String(p.timezone), name: place || `${p.latitude}, ${p.longitude}`, place};
    } catch { return null; }
}
export function formatCoordinates(latitude, longitude) {
    const part = (value, positive, negative) => `${Math.abs(value).toFixed(4)}° ${value < 0 ? negative : positive}`;
    return `${part(latitude, 'N', 'S')}, ${part(longitude, 'E', 'W')}`;
}
// Header text: the user's display name, else the searched place ("Tehran"
// with "Tehran Province, Iran" muted), else rounded coordinates.
export function locationTitle(location, displayName = '') {
    if (!location) return {title: 'Choose a location', subtitle: '', description: 'No weather location selected'};
    const own = String(displayName ?? '').trim().slice(0, 60);
    const coordinates = formatCoordinates(location.latitude, location.longitude);
    if (own) return {title: own, subtitle: '', description: `${own}, ${location.place || coordinates}`};
    if (location.place) {
        const [first, ...rest] = location.place.split(',').map(part => part.trim()).filter(Boolean);
        return {title: first, subtitle: rest.join(', '), description: location.place};
    }
    return {title: coordinates, subtitle: '', description: coordinates};
}
// Search results repeat the city as its province ("Tehran, Tehran, Iran").
export function placeName(...parts) {
    const seen = new Set();
    return parts.map(part => String(part ?? '').trim()).filter(part => {
        const key = part.toLowerCase();
        if (!part || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).join(', ');
}
export function localTime(timezone, now = Date.now()) {
    const parts = new Intl.DateTimeFormat('en-CA', {timeZone: timezone, year: 'numeric',
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'})
        .formatToParts(new Date(now));
    const p = Object.fromEntries(parts.map(item => [item.type, item.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export function condition(code) {
    if (code === 0) return 'Clear sky';
    if ([1, 2].includes(code)) return 'Partly cloudy';
    if (code === 3) return 'Overcast';
    if ([45, 48].includes(code)) return 'Fog';
    if ([51, 53, 55, 56, 57].includes(code)) return 'Drizzle';
    if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return 'Rain';
    if ([71, 73, 75, 77, 85, 86].includes(code)) return 'Snow';
    if ([95, 96, 99].includes(code)) return 'Thunderstorm';
    return 'Conditions unavailable';
}
// met.no symbol words map to the condition vocabulary weatherSceneKind sorts by;
// the _day/_night/_polartwilight suffix is stripped first.
export function metCondition(code) {
    const base = String(code ?? '').replace(/_(?:day|night|polartwilight)$/, '');
    const exact = {clearsky: 'Clear sky', fair: 'Mostly clear', partlycloudy: 'Partly cloudy',
        cloudy: 'Overcast', fog: 'Fog'}[base];
    if (exact) return exact;
    const kind = ['sleet', 'snow', 'thunder', 'rain', 'drizzle'].find(word => base.includes(word));
    if (!kind) return 'Conditions unavailable';
    const name = {sleet: 'Sleet', snow: 'Snow', thunder: 'Thunderstorm', rain: 'Rain', drizzle: 'Drizzle'}[kind];
    return (base.startsWith('heavy') ? 'Heavy ' : base.startsWith('light') ? 'Light ' : '') +
        (base.includes('showers') ? `${name} showers` : name);
}
export function weatherUrl(provider, location) {
    const {latitude: lat, longitude: lon} = location;
    if (provider === 'wttr') return `https://wttr.in/${lat},${lon}?format=j1`;
    if (provider === 'met') return 'https://api.met.no/weatherapi/locationforecast/2.0/complete' +
        `?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`; // met.no answers 403 beyond four decimals
    return `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
        '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,is_day' +
        '&hourly=temperature_2m,precipitation_probability,weather_code,is_day' +
        '&daily=temperature_2m_max,temperature_2m_min&forecast_days=2' +
        `&timezone=${encodeURIComponent(location.timezone)}`;
}
const dayFlag = value => value === 0 ? false : value === 1 ? true : null;
// wttr.in gives sunrise/sunset as "06:21 AM"; minutes after midnight or null.
function clockMinutes(text) {
    const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(text ?? '').trim());
    if (!match) return null;
    const hour = Number(match[1]) % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
    return hour * 60 + Number(match[2]);
}
function wttrDaylight(day, time) {
    const astronomy = day?.astronomy?.[0];
    const rise = clockMinutes(astronomy?.sunrise), set = clockMinutes(astronomy?.sunset);
    if (rise === null || set === null || !time) return null;
    const minutes = Number(time.slice(11, 13)) * 60 + Number(time.slice(14, 16));
    return minutes >= rise && minutes < set;
}
const metSymbol = point => point?.data?.next_1_hours?.summary?.symbol_code ?? point?.data?.next_6_hours?.summary?.symbol_code ?? '';
const metDaylight = symbol => /_day$/.test(symbol) ? true : /_night$/.test(symbol) ? false : null;

export function normalize(provider, body, location, now = Date.now()) {
    let current, hourly, observedAt;
    const local = localTime(location.timezone, now);
    const today = local.slice(0, 10);
    if (provider === 'open-meteo') {
        const c = body.current ?? {};
        const daily = body.daily ?? {};
        const day = (daily.time ?? []).indexOf(today);
        current = {temperature: number(c.temperature_2m), feelsLike: number(c.apparent_temperature),
            humidity: number(c.relative_humidity_2m), wind: number(c.wind_speed_10m), windFrom: number(c.wind_direction_10m), isDay: dayFlag(c.is_day), condition: condition(c.weather_code),
            high: day < 0 ? null : number(daily.temperature_2m_max?.[day]), low: day < 0 ? null : number(daily.temperature_2m_min?.[day])};
        observedAt = typeof c.time === 'string' ? c.time : null;
        hourly = (body.hourly?.time ?? []).map((time, i) => {
            const code = number(body.hourly.weather_code?.[i]);
            return {time, temperature: number(body.hourly.temperature_2m?.[i]),
                rain: number(body.hourly.precipitation_probability?.[i]),
                kind: code === null ? null : weatherSceneKind({condition: condition(code), isDay: dayFlag(body.hourly.is_day?.[i])})};
        });
    } else if (provider === 'met') {
        // met.no is forecast-only: the entry covering now stands in for current conditions.
        const series = body.properties?.timeseries ?? [];
        let entry = null;
        for (const point of series) {
            if (Date.parse(point.time) > now) break;
            entry = point;
        }
        const details = entry?.data?.instant?.details ?? {};
        const symbol = metSymbol(entry);
        // No daily summary: a high/low from the remaining hours would be misleading.
        current = {temperature: number(details.air_temperature), feelsLike: number(details.apparent_air_temperature),
            humidity: number(details.relative_humidity),
            wind: details.wind_speed == null ? null : Math.round(details.wind_speed * 3.6), // m/s to km/h
            windFrom: number(details.wind_from_direction),
            isDay: metDaylight(symbol), condition: metCondition(symbol), high: null, low: null};
        observedAt = entry?.time ?? null; // UTC with offset; never shown as local time
        hourly = series.filter(point => Number.isFinite(Date.parse(point.time)))
            .map(point => {
                const pointSymbol = metSymbol(point);
                return {time: localTime(location.timezone, Date.parse(point.time)),
                    temperature: number(point.data?.instant?.details?.air_temperature),
                    rain: number(point.data?.next_1_hours?.details?.probability_of_precipitation),
                    kind: pointSymbol ? weatherSceneKind({condition: metCondition(pointSymbol), isDay: metDaylight(pointSymbol)}) : null};
            });
    } else {
        const c = body.current_condition?.[0] ?? {};
        const days = body.weather ?? [];
        const first = days.find(day => day.date === today);
        current = {temperature: number(c.temp_C), feelsLike: number(c.FeelsLikeC),
            humidity: number(c.humidity), wind: number(c.windspeedKmph), windFrom: number(c.winddirDegree), isDay: wttrDaylight(first, local),
            condition: String(c.weatherDesc?.[0]?.value || 'Conditions unavailable').trim().slice(0, 100),
            high: number(first?.maxtempC), low: number(first?.mintempC)};
        // wttr's observation_time is UTC; do not pretend it is the user's local time.
        observedAt = c.observation_time ? `${String(c.observation_time).slice(0, 30)} UTC` : null;
        hourly = days.flatMap(day => (day.hourly ?? []).map(h => {
            const time = `${day.date}T${String(Math.floor(Number(h.time) / 100)).padStart(2, '0')}:00`;
            const text = String(h.weatherDesc?.[0]?.value ?? '').trim();
            return {time, temperature: number(h.tempC), rain: number(h.chanceofrain),
                kind: text ? weatherSceneKind({condition: text, isDay: wttrDaylight(day, time)}) : null};
        }));
    }
    if (current.temperature === null || Math.abs(current.temperature) > 100)
        throw new Error('Invalid weather response');
    hourly = hourly.filter(h => typeof h.time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(h.time) && h.temperature !== null)
        .sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
    // The forecast step covering now supplies the current chance of precipitation.
    const covering = hourly.filter(h => h.time <= local).pop();
    current.rain = covering?.rain ?? null;
    hourly = hourly.filter(h => h.time >= local).slice(0, 24);
    return {provider, updatedAt: now, observedAt, current, hourly};
}
// Compact display form ("13°"); the full form stays in accessible names.
export function shortTemperature(value, unit = 'celsius') {
    return value === null || value === undefined ? '—' : `${Math.round(unit === 'fahrenheit' ? value * 9 / 5 + 32 : value)}°`;
}
export function temperature(value, unit = 'celsius') {
    return value === null || value === undefined ? '—' : `${Math.round(unit === 'fahrenheit' ? value * 9 / 5 + 32 : value)}°${unit === 'fahrenheit' ? 'F' : 'C'}`;
}

// Inject I/O and scheduling so cancellation, fallback and lifecycle are testable.
export class WeatherController {
    constructor({fetch, cancel, schedule, unschedule, emit, now = Date.now, online = () => true}) {
        Object.assign(this, {fetch, cancel, schedule, unschedule, emit, now, online});
        this.active = false;
        this.generation = 0;
        this.state = {status: 'unconfigured', data: null, stale: false};
        this.failures = 0;
        this.blocked = new Set();
    }
    configure(location, preferred = 'open-meteo') {
        this.invalidate();
        this.location = location;
        this.preferred = preferred;
        this.failures = 0;
        this.nextAttempt = 0;
        this.blocked.clear();
        this.state = {status: location ? 'idle' : 'unconfigured', data: null, stale: false};
        this.emit(this.state);
        if (this.active) this.refresh();
    }
    invalidate() {
        this.generation++;
        this.cancel();
        if (this.timer) this.unschedule(this.timer);
        this.timer = null;
        this.pending = false;
    }
    setActive(active) {
        if (this.active === active) return;
        this.active = active;
        if (active) this.refresh();
        else {
            this.invalidate();
            if (this.state.status === 'loading') this.state = {...this.state, status: this.state.data ? 'ready' : 'idle'};
        }
    }
    arm(delay) {
        if (!this.active || this.timer) return;
        this.timer = this.schedule(Math.max(1000, delay), () => { this.timer = null; this.refresh(); });
    }
    async refresh(force = false) {
        if (!this.active || !this.location || this.pending) return;
        const age = this.now() - (this.state.data?.updatedAt ?? 0);
        if (!force && this.state.data && age < FRESH_MS) {
            this.state = {...this.state, stale: false};
            this.emit(this.state);
            this.arm(FRESH_MS - age);
            return;
        }
        if (!force && this.now() < this.nextAttempt) { this.arm(this.nextAttempt - this.now()); return; }
        if (force) this.blocked.clear();
        if (this.timer) this.unschedule(this.timer);
        this.timer = null;
        const generation = ++this.generation;
        this.pending = true;
        this.state = {...this.state, status: 'loading', stale: Boolean(this.state.data && age >= FRESH_MS), error: null};
        this.emit(this.state);
        let data = null;
        const providers = [this.preferred, ...PROVIDERS.filter(p => p !== this.preferred)];
        if (this.online()) for (const provider of providers) {
            if (this.blocked.has(provider)) continue;
            try {
                const body = await this.fetch(weatherUrl(provider, this.location));
                if (generation !== this.generation) return;
                data = normalize(provider, body, this.location, this.now());
                break;
            } catch (error) {
                if (generation !== this.generation) return;
                if ([401, 403, 429].includes(error.status)) this.blocked.add(provider);
            }
        }
        if (generation !== this.generation) return;
        this.pending = false;
        if (data) {
            this.failures = 0;
            this.nextAttempt = 0;
            this.state = {status: 'ready', stale: false, data, error: null};
            this.arm(FRESH_MS);
        } else {
            this.state = {...this.state, status: this.online() ? 'unavailable' : 'offline',
                stale: Boolean(this.state.data), error: 'Weather unavailable. Check your connection and retry.'};
            this.nextAttempt = this.now() + Math.min(FRESH_MS, 60000 * 2 ** Math.min(this.failures++, 4)) * (0.9 + Math.random() * 0.2);
            if (this.blocked.size < PROVIDERS.length) this.arm(this.nextAttempt - this.now());
        }
        this.emit(this.state);
    }
    stop() { this.active = false; this.invalidate(); }
}

// Missing day/night data preserves the existing daytime fallback.
export function weatherSceneKind(current) {
    const text = String(current?.condition ?? '').toLowerCase();
    const base = /snow|sleet|ice/.test(text) ? 'snow' : /rain|drizzle|thunder/.test(text) ? 'rain'
        : /clear|sunny/.test(text) ? 'sun' : 'clouds';
    return current?.isDay === false ? (base === 'sun' ? 'night' : `${base}-night`) : base;
}
