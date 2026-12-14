import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import GdkPixbuf from 'gi://GdkPixbuf';

// OpenStreetMap standard tiles for the preferences route editor and the
// Commute tab's map. Soup honors HTTP cache validators, expiry and cache size
// (the tile policy requires it); each process keeps its own cache directory.
// Only tiles for the area on screen are requested: never prefetch.
export class MapTiles {
    constructor({cacheName = 'map-tiles', client = 'RouteEditor', maxSize = 32 * 1024 * 1024} = {}) {
        const path = GLib.build_filenamev([GLib.get_user_cache_dir(), 'ubuntu-island', cacheName]);
        GLib.mkdir_with_parents(path, 0o700);
        this.cache = new Soup.Cache({cache_dir: path, cache_type: Soup.CacheType.SINGLE_USER});
        this.cache.set_max_size(maxSize); this.cache.load();
        // A stable, distinct User-Agent naming the app and its contact page.
        this.session = new Soup.Session({timeout: 12, max_conns: 4, max_conns_per_host: 4,
            user_agent: `UbuntuIsland/11 ${client} (https://github.com/mhbahmani/ubuntu-dynamic-island)`});
        this.session.add_feature(this.cache);
        this.cancel = new Gio.Cancellable();
    }
    async get(key, cancellable = this.cancel) {
        const message = Soup.Message.new('GET', `https://tile.openstreetmap.org/${key}.png`);
        message.set_flags(Soup.MessageFlags.NO_REDIRECT);
        const stream = await new Promise((resolve, reject) => this.session.send_async(message, GLib.PRIORITY_DEFAULT,
            cancellable, (s, r) => { try { resolve(s.send_finish(r)); } catch (e) { reject(e); } }));
        try {
            if (message.status_code !== 200 || message.get_response_headers().get_content_length() > 512 * 1024)
                throw new Error('Map tile unavailable');
            const chunks = []; let size = 0;
            while (true) {
                const bytes = await new Promise((resolve, reject) => stream.read_bytes_async(8192, GLib.PRIORITY_DEFAULT,
                    cancellable, (s, r) => { try { resolve(s.read_bytes_finish(r)); } catch (e) { reject(e); } }));
                if (!bytes.get_size()) break;
                size += bytes.get_size(); if (size > 512 * 1024) throw new Error('Map tile too large');
                chunks.push(bytes.get_data());
            }
            const data = new Uint8Array(size); let offset = 0;
            for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
            const input = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(data));
            return await new Promise((resolve, reject) => GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(input,
                256, 256, false, cancellable, (_s, r) => {
                    try { resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(r)); } catch (e) { reject(e); }
                }));
        } finally {
            stream.close_async(GLib.PRIORITY_DEFAULT, null, (s, r) => { try { s.close_finish(r); } catch { /* Closing. */ } });
        }
    }
    stop() { this.cancel.cancel(); this.session.abort(); this.cache.dump(); }
}
