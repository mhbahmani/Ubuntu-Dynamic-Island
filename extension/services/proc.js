// Pure functions, intentionally independent of GNOME; testable with Node.

export function parseCpu(text) {
    const row = text.split('\n').find(line => /^cpu\s/.test(line));
    if (!row) throw new Error('Missing aggregate CPU row');
    // guest/guest_nice are already included in user/nice; do not count twice.
    const numbers = row.trim().split(/\s+/).slice(1, 9).map(Number);
    if (numbers.length < 4 || numbers.some(value => !Number.isFinite(value) || value < 0))
        throw new Error('Invalid aggregate CPU counters');
    const idle = (numbers[3] ?? 0) + (numbers[4] ?? 0);
    const total = numbers.reduce((sum, item) => sum + item, 0);
    return {idle, total};
}

export function cpuPercent(previous, current) {
    if (!previous) return null;
    const total = current.total - previous.total;
    const idle = current.idle - previous.idle;
    if (total <= 0) return null;
    return Math.max(0, Math.min(100, 100 * (1 - idle / total)));
}

export function memoryUsage(text) {
    const field = name => {
        const match = text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'));
        return match ? Number(match[1]) : null;
    };
    const total = field('MemTotal');
    const available = field('MemAvailable');
    if (total === null || available === null || total <= 0) return null;
    const swapTotal = field('SwapTotal'), swapFree = field('SwapFree');
    const hasSwap = swapTotal !== null && swapFree !== null && swapTotal > 0;
    return {
        usedBytes: Math.max(0, total - available) * 1024, // meminfo reports kB
        totalBytes: total * 1024,
        percent: Math.max(0, Math.min(100, 100 * (total - available) / total)),
        // Machines without swap report a zero total; leave the swap fields null.
        swapUsedBytes: hasSwap ? Math.max(0, swapTotal - swapFree) * 1024 : null,
        swapPercent: hasSwap ? Math.max(0, Math.min(100, 100 * (swapTotal - swapFree) / swapTotal)) : null,
    };
}

export function memoryPercent(text) {
    return memoryUsage(text)?.percent ?? null;
}

// First field of /proc/loadavg: the 1-minute average of runnable tasks.
export function parseLoadAvg(text) {
    const match = String(text).match(/^\s*([0-9]+(?:\.[0-9]+)?)\s/);
    return match ? Number(match[1]) : null;
}

// One cpuN row per logical core; 0 when the text carries only the aggregate.
export function countCores(text) {
    return text.split('\n').filter(line => /^cpu\d+\s/.test(line)).length;
}

// The same idle/total counters as parseCpu, one entry per cpuN row in order.
// A malformed row yields null so one bad core cannot hide the others.
export function parseCores(text) {
    return text.split('\n').filter(line => /^cpu\d+\s/.test(line)).map(line => {
        try { return parseCpu(line.replace(/^cpu\d+/, 'cpu')); } catch { return null; }
    });
}

export function corePercents(previous, current) {
    if (!previous || previous.length !== current.length) return null;
    return current.map((core, index) =>
        core && previous[index] ? cpuPercent(previous[index], core) : null);
}

// Folds many logical cores into at most `limit` bars, keeping the busiest core
// of each group so one saturated core stays visible on large machines.
export function coreBars(percents, limit = 16) {
    if (!percents?.length) return [];
    const size = Math.ceil(percents.length / Math.max(1, limit));
    const bars = [];
    for (let start = 0; start < percents.length; start += size) {
        const group = percents.slice(start, start + size).filter(Number.isFinite);
        bars.push(group.length ? Math.max(...group) : null);
    }
    return bars;
}

// hwmon drivers that report the CPU package (or die) as temp1, best first.
const CPU_SENSORS = ['coretemp', 'k10temp', 'zenpower', 'cpu_thermal', 'soc_thermal'];

// `names` maps an hwmon directory to its driver name. Returns the temp1 input
// of the preferred CPU sensor, or null when none is known.
export function cpuTemperaturePath(names) {
    let best = null;
    for (const [dir, name] of Object.entries(names)) {
        const rank = CPU_SENSORS.indexOf(String(name).trim());
        if (rank >= 0 && (!best || rank < best.rank)) best = {dir, rank};
    }
    return best ? `${best.dir}/temp1_input` : null;
}

// hwmon reports millidegrees Celsius; reject values no CPU sensor produces.
export function parseTemperature(text) {
    const value = Number(String(text).trim()) / 1000;
    return Number.isFinite(value) && value > -40 && value < 150 && String(text).trim() !== '' ? value : null;
}

export function diskUsage(size, free) {
    if (!Number.isFinite(size) || !Number.isFinite(free) || size <= 0 || free < 0) return null;
    const freeBytes = Math.min(size, free);
    return {sizeBytes: size, freeBytes, percent: 100 * (size - freeBytes) / size};
}

export function formatCapacity(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    // Disks reach terabytes; a decimal adds nothing at three digits.
    if (bytes >= 1000 * 1024 ** 3) return `${(bytes / 1024 ** 4).toFixed(1)} TB`;
    if (bytes >= 100 * 1024 ** 3) return `${Math.round(bytes / 1024 ** 3)} GB`;
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
    return `${Math.round(bytes / 1024)} kB`;
}

export function networkBytes(text, iface) {
    const rows = text.split('\n').slice(2);
    for (const row of rows) {
        const match = row.match(/^\s*([^:]+):\s*(.+)$/);
        if (!match || match[1].trim() !== iface) continue;
        const values = match[2].trim().split(/\s+/).map(Number);
        if (values.length < 16) return null;
        return {rx: values[0], tx: values[8]};
    }
    return null;
}

// Picks the default-route interface with the lowest routing metric, so VPN
// tunnels (tun0/wg0 usually at 0) win over the physical link. Rows missing a
// metric column rank last, keeping the classic "first default route" behavior.
export function defaultInterface(text, ipv6 = '') {
    let best = null;
    for (const row of text.split('\n').slice(1)) {
        const fields = row.trim().split(/\s+/);
        if (fields.length < 4 || fields[1] !== '00000000') continue;
        const flags = parseInt(fields[3], 16);
        if (!Number.isFinite(flags) || !(flags & 1)) continue; // interface must be up
        const metric = fields.length > 6 ? Number(fields[6]) : Number.POSITIVE_INFINITY;
        if (!best || metric < best.metric) best = {iface: fields[0], metric};
    }
    // IPv6-only connections have no IPv4 default. Ignore the kernel's reject
    // defaults (including lo) and choose the lowest-metric usable IPv6 route.
    if (!best) for (const row of ipv6.trim().split('\n')) {
        const fields = row.trim().split(/\s+/);
        if (fields.length !== 10 || !/^0{32}$/.test(fields[0]) || fields[1] !== '00' ||
            !/^0{32}$/.test(fields[2]) || fields[3] !== '00' || fields[9] === 'lo') continue;
        const flags = parseInt(fields[8], 16), metric = parseInt(fields[5], 16);
        if (!(flags & 1) || (flags & 0x200) || !Number.isFinite(metric)) continue;
        if (!best || metric < best.metric) best = {iface: fields[9], metric};
    }
    return best ? best.iface : null;
}

export function formatRate(bytesPerSecond) {
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) return '—';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB', 'YiB'];
    let value = bytesPerSecond, unit = 0;
    const rounded = () => unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
    while (rounded() >= 1000 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    const number = unit === 0 ? String(rounded())
        : rounded() >= 1000 ? value.toExponential(1) : rounded().toFixed(1);
    return `${number} ${units[unit]}/s`;
}
