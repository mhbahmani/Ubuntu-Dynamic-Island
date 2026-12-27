import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {parseCpu, cpuPercent, memoryUsage, parseLoadAvg, countCores, networkBytes, defaultInterface, formatRate,
    parseCores, corePercents, cpuTemperaturePath, parseTemperature, diskUsage} from './proc.js';

// Free space changes slowly; statfs at most this often while the tab shows.
const DISK_SECONDS = 30;
// hwmon directories probed once for a CPU temperature sensor.
const HWMON_PROBES = 32;

// Reads small procfs snapshots at a configurable cadence. Avoid heavier
// operations in GNOME Shell.
function read(path, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file, result) => {
            try {
                const [ok, bytes] = file.load_contents_finish(result);
                if (!ok) throw new Error(`Failed reading ${path}`);
                resolve(new TextDecoder().decode(bytes));
            } catch (error) { reject(error); }
        });
    });
}

function filesystem(path, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).query_filesystem_info_async('filesystem::size,filesystem::free',
            GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                try {
                    const info = file.query_filesystem_info_finish(result);
                    resolve(diskUsage(Number(info.get_attribute_uint64('filesystem::size')),
                        Number(info.get_attribute_uint64('filesystem::free'))));
                } catch (error) { reject(error); }
            });
    });
}

// The aggregate sampler runs whenever the module is enabled (the notch uses it).
// Temperature and disk are read only while a consumer marks the detail active.
export class SystemMonitor {
    constructor(onChange, intervalSeconds = 2, onDetail = null) {
        this._onChange = onChange;
        this._onDetail = onDetail;
        this._detailActive = false;
        this._detailBusy = false;
        this._detailGeneration = 0;
        this._sensor = undefined; // undefined: not probed yet; null: none found
        this._disk = null;
        this._diskTime = 0;
        this._previousCores = null;
        this._interval = Math.max(1, Math.round(intervalSeconds));
        this._timer = 0;
        this._previousCpu = null;
        this._previousNetwork = null;
        this._cores = 0;
        this._iface = null;
        this._alive = false;
        this._busy = false;
        this._generation = 0;
    }

    start() {
        if (this._alive) return;
        this._alive = true;
        this._previousCpu = this._previousNetwork = this._previousCores = null;
        this._tick();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._interval, () => {
            this._tick();
            this._readDetail();
            return GLib.SOURCE_CONTINUE;
        });
        this._readDetail();
    }

    // Showing the System tab reads temperature and disk at once, then on each
    // sample; hiding it cancels outstanding reads and stops further ones.
    setDetailActive(active) {
        active = Boolean(active);
        if (active === this._detailActive) return;
        this._detailActive = active;
        if (active) this._readDetail();
        else this._cancelDetail();
    }

    _cancelDetail() {
        this._detailGeneration++;
        this._detailBusy = false;
        this._cancelDetailRead?.();
        this._cancelDetailRead = null;
    }

    async _findSensor(cancel) {
        const dirs = Array.from({length: HWMON_PROBES}, (_, i) => `/sys/class/hwmon/hwmon${i}`);
        const results = await Promise.allSettled(dirs.map(dir => read(`${dir}/name`, cancel)));
        const names = {};
        results.forEach((result, i) => { if (result.status === 'fulfilled') names[dirs[i]] = result.value; });
        return cpuTemperaturePath(names);
    }

    async _readDetail() {
        if (!this._alive || !this._detailActive || this._detailBusy) return;
        this._detailBusy = true;
        const generation = ++this._detailGeneration;
        const cancel = new Gio.Cancellable();
        let timedOut = false;
        let deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            deadline = 0;
            timedOut = true;
            cancel.cancel();
            return GLib.SOURCE_REMOVE;
        });
        this._cancelDetailRead = () => {
            if (deadline) GLib.Source.remove(deadline);
            deadline = 0;
            cancel.cancel();
        };
        const current = () => this._alive && this._detailActive && generation === this._detailGeneration;
        try {
            if (this._sensor === undefined) {
                const sensor = await this._findSensor(cancel);
                if (!current()) return;
                // A probe cut short by the deadline is retried on the next read.
                if (!timedOut) this._sensor = sensor;
            }
            const now = GLib.get_monotonic_time() / 1e6;
            const wantDisk = !this._diskTime || now - this._diskTime >= DISK_SECONDS;
            const [temperature, disk] = await Promise.allSettled([
                this._sensor ? read(this._sensor, cancel) : Promise.resolve(''),
                wantDisk ? filesystem(GLib.get_home_dir(), cancel) : Promise.resolve(this._disk),
            ]);
            if (!current()) return;
            if (wantDisk) {
                this._disk = disk.status === 'fulfilled' ? disk.value : null;
                this._diskTime = now;
            }
            this._onDetail?.({
                temperature: temperature.status === 'fulfilled' ? parseTemperature(temperature.value) : null,
                disk: this._disk,
            });
        } catch (e) {
            if (current()) console.warn(`[Ubuntu Island] System detail: ${e.message}`);
        } finally {
            if (deadline) GLib.Source.remove(deadline);
            if (generation === this._detailGeneration) {
                this._detailBusy = false;
                this._cancelDetailRead = null;
            }
        }
    }

    async _tick() {
        if (!this._alive || this._busy) return;
        this._busy = true;
        const generation = ++this._generation;
        const cancel = new Gio.Cancellable();
        let deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            deadline = 0;
            cancel.cancel();
            return GLib.SOURCE_REMOVE;
        });
        this._cancelRead = () => {
            if (deadline) GLib.Source.remove(deadline);
            deadline = 0;
            cancel.cancel();
        };
        try {
            const results = await Promise.allSettled(
                ['/proc/stat', '/proc/meminfo', '/proc/net/route', '/proc/net/dev', '/proc/loadavg', '/proc/net/ipv6_route']
                    .map(path => read(path, cancel)));
            if (!this._alive || generation !== this._generation) return;
            // A missing route table must not discard healthy CPU/RAM samples.
            const [stat, meminfo, route, network, loadavg, route6] = results.map(result =>
                result.status === 'fulfilled' ? result.value : '');
            let cpu = null;
            try { cpu = parseCpu(stat); } catch { /* Only this sample is missing. */ }
            const cpuValue = cpu ? cpuPercent(this._previousCpu, cpu) : null;
            this._previousCpu = cpu;
            this._cores = this._cores || countCores(stat);
            const cores = parseCores(stat);
            const coreValues = corePercents(this._previousCores, cores);
            this._previousCores = cores.length ? cores : null;
            // Load as a share of logical cores keeps the 0–100 chart scale honest.
            const loadAvg = parseLoadAvg(loadavg);
            const loadPercent = loadAvg == null
                ? null : Math.max(0, Math.min(100, 100 * loadAvg / Math.max(1, this._cores)));
            const usage = memoryUsage(meminfo);
            const iface = defaultInterface(route, route6);
            if (iface !== this._iface) this._previousNetwork = null; // counters are per interface
            this._iface = iface;
            const now = GLib.get_monotonic_time() / 1e6;
            const current = iface ? networkBytes(network, iface) : null;
            let rx = '—', tx = '—', rxBytes = null, txBytes = null;
            if (current && this._previousNetwork) {
                const dt = now - this._previousNetwork.time;
                if (dt > 0.1) {
                    rxBytes = Math.max(0, current.rx - this._previousNetwork.rx) / dt;
                    rx = formatRate(rxBytes);
                    txBytes = Math.max(0, current.tx - this._previousNetwork.tx) / dt;
                    tx = formatRate(txBytes);
                }
            }
            this._previousNetwork = current ? {...current, time: now} : null;
            this._onChange({
                cpu: cpuValue,
                cores: coreValues,
                memory: usage?.percent ?? null,
                memoryUsed: usage?.usedBytes ?? null,
                memoryTotal: usage?.totalBytes ?? null,
                swapUsed: usage?.swapUsedBytes ?? null,
                swapPercent: usage?.swapPercent ?? null,
                loadAvg,
                loadPercent,
                iface: iface ?? 'No default route',
                rx, tx, rxBytes, txBytes,
                // Counters since the interface came up, not since login.
                rxTotal: current?.rx ?? null, txTotal: current?.tx ?? null,
            });
        } catch (e) {
            if (!this._alive || generation !== this._generation) return;
            console.warn(`[Ubuntu Island] Metrics: ${e.message}`);
            this._onChange({cpu: null, memory: null, memoryUsed: null, loadAvg: null, loadPercent: null,
                iface: 'Unavailable', rx: '—', tx: '—'});
        } finally {
            if (deadline) GLib.Source.remove(deadline);
            if (generation === this._generation) {
                this._busy = false;
                this._cancelRead = null;
            }
        }
    }

    stop() {
        this._alive = false;
        this._generation++;
        this._busy = false;
        this._cancelRead?.();
        this._cancelRead = null;
        this._cancelDetail();
        if (this._timer) GLib.Source.remove(this._timer);
        this._timer = 0;
    }
}
