import St from 'gi://St';
import Clutter from 'gi://Clutter';
import {invalidateBackdrop} from './backdrop.js';
import {pct} from './widgets.js';

// Static System tab gauges: each repaints only when the metrics sampler hands
// it a different value and it is mapped. No animation and no timers.
// Colours come from the theme's chart colour (`.ubuntu-island-gauge`).
const clamp = value => Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
const scaleFactor = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

class Drawing {
    constructor(styleClass) {
        this.area = new St.DrawingArea({style_class: `ubuntu-island-gauge ${styleClass}`});
        this.area.connect('repaint', () => {
            const cr = this.area.get_context();
            try {
                const color = this.area.get_theme_node().get_foreground_color();
                this._paint(cr, ...this.area.get_surface_size(),
                    [color.red / 255, color.green / 255, color.blue / 255]);
            } finally {
                cr.$dispose();
            }
        });
        this.area.connect('notify::mapped', () => this.redraw());
    }

    redraw() {
        if (!this.area.mapped) return;
        this.area.queue_repaint();
        invalidateBackdrop(this.area);
    }
}

// A ring with the percentage label centred inside it. The ring's CSS size is
// in em, so it grows with enlarged text and the label always fits inside.
export class RingGauge extends Drawing {
    constructor(valueClass = 'ubuntu-island-metric-value ubuntu-island-ring-value') {
        super('ubuntu-island-ring');
        this._value = null;
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this.area);
        this.label = new St.Label({text: '—', style_class: valueClass,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this.label);
    }

    set(value) {
        this.label.text = pct(value);
        const next = clamp(value);
        // Whole percents are all a ring this size can show.
        if ((next == null ? null : Math.round(next)) === (this._value == null ? null : Math.round(this._value))) return;
        this._value = next;
        this.redraw();
    }

    _paint(cr, width, height, color) {
        const size = Math.min(width, height);
        const line = Math.max(2 * scaleFactor(), Math.round(size * 0.1));
        const radius = size / 2 - line / 2;
        const [x, y] = [width / 2, height / 2];
        cr.setLineWidth(line);
        cr.setLineCap(1); // Cairo.LineCap.ROUND
        cr.setSourceRGBA(...color, 0.18);
        cr.arc(x, y, radius, 0, 2 * Math.PI);
        cr.stroke();
        if (!this._value) return;
        cr.setSourceRGBA(...color, 0.95);
        const start = -Math.PI / 2;
        cr.arc(x, y, radius, start, start + 2 * Math.PI * this._value / 100);
        cr.stroke();
    }
}

// One bar per logical core (folded into groups on large machines).
export class BarStrip extends Drawing {
    constructor() {
        super('ubuntu-island-core-bars');
        this._values = [];
        this.area.y_expand = true;
    }

    get actor() {
        return this.area;
    }

    set(values) {
        const next = (values ?? []).map(value => clamp(value) == null ? null : Math.round(clamp(value)));
        if (next.length === this._values.length && next.every((value, i) => value === this._values[i])) return;
        this._values = next;
        this.redraw();
    }

    _paint(cr, width, height, color) {
        const count = this._values.length;
        if (!count) return;
        const scale = scaleFactor();
        const gap = (count > 12 ? 2 : 3) * scale;
        const bar = Math.max(scale, (width - gap * (count - 1)) / count);
        const radius = Math.min(2 * scale, bar / 2);
        const rect = (x, top, h) => {
            const r = Math.min(radius, h / 2);
            cr.newSubPath();
            cr.arc(x + bar - r, top + r, r, -Math.PI / 2, 0);
            cr.arc(x + bar - r, top + h - r, r, 0, Math.PI / 2);
            cr.arc(x + r, top + h - r, r, Math.PI / 2, Math.PI);
            cr.arc(x + r, top + r, r, Math.PI, 3 * Math.PI / 2);
            cr.closePath();
        };
        this._values.forEach((value, i) => {
            const x = i * (bar + gap);
            cr.setSourceRGBA(...color, 0.14);
            rect(x, 0, height);
            cr.fill();
            if (value == null) return;
            const h = Math.max(2 * scale, height * value / 100);
            cr.setSourceRGBA(...color, 0.95);
            rect(x, height - h, h);
            cr.fill();
        });
    }
}

// A slim horizontal fill, used for swap.
export class MeterBar extends Drawing {
    constructor() {
        super('ubuntu-island-meter');
        this._value = null;
        this.area.x_expand = true;
    }

    get actor() {
        return this.area;
    }

    set(value) {
        const next = clamp(value) == null ? null : Math.round(clamp(value));
        if (next === this._value) return;
        this._value = next;
        this.redraw();
    }

    _paint(cr, width, height, color) {
        const r = height / 2;
        const pill = w => {
            cr.newSubPath();
            cr.arc(w - r, r, r, -Math.PI / 2, Math.PI / 2);
            cr.arc(r, r, r, Math.PI / 2, 3 * Math.PI / 2);
            cr.closePath();
        };
        cr.setSourceRGBA(...color, 0.18);
        pill(width);
        cr.fill();
        if (!this._value) return;
        cr.setSourceRGBA(...color, 0.95);
        pill(Math.max(height, width * this._value / 100));
        cr.fill();
    }
}
