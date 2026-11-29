import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import {notchExtent, notchSlots} from '../services/notch-motion.js';

// Position of `actor` in `container` from the allocations just made,
// ignoring transforms such as a title's scroll offset.
function origin(actor, container) {
    let x = 0, y = 0;
    for (let current = actor; current && current !== container; current = current.get_parent()) {
        const box = current.get_allocation_box();
        x += box.x1;
        y += box.y1;
    }
    return [x, y];
}

// Show `actor` (at `x`, `width` wide in row coordinates) only within
// [`start`, `start + size`]; no clip when the region covers it.
function clipTo(actor, x, width, height, start, size) {
    const left = Math.max(0, start - x);
    const right = Math.min(width, start + size - x);
    if (left > 0.5 || right < width - 0.5) actor.set_clip(left, 0, Math.max(0, right - left), height);
    else if (actor.has_clip) actor.remove_clip();
}

// A row of collapsed notch items at their natural widths. ui/pill.js sets an
// item's `presence` (0–1) while it enters or leaves and its `span` while its
// content changes in place, so neighbours glide with the surface instead of
// jumping. Each item is clipped to its share of the row. `ghosts` are old
// text cross-fading out over the label that replaced it.
export const NotchLayout = GObject.registerClass(
class NotchLayout extends Clutter.LayoutManager {
    _init() {
        super._init();
        this.spacing = 0;
        this.presence = new Map();
        this.span = new Map();
        this.ghosts = new Map(); // ghost → {label, group, width}
    }

    _items(container) {
        return container.get_children().filter(child => child.visible && !this.ghosts.has(child)).map(child => ({child,
            width: child.get_preferred_width(-1)[1], presence: this.presence.get(child) ?? 1, span: this.span.get(child)}));
    }

    vfunc_get_preferred_width(container, _forHeight) {
        const width = notchExtent(this._items(container), this.spacing);
        return [width, width];
    }

    vfunc_get_preferred_height(container, _forWidth) {
        let minimum = 0, natural = 0;
        for (const child of container.get_children()) {
            if (!child.visible || this.ghosts.has(child)) continue;
            const [min, nat] = child.get_preferred_height(-1);
            minimum = Math.max(minimum, min);
            natural = Math.max(natural, nat);
        }
        return [minimum, natural];
    }

    vfunc_allocate(container, box) {
        const items = this._items(container);
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        const childBox = new Clutter.ActorBox();
        const regions = new Map();
        notchSlots(items, box.get_width(), this.spacing, rtl).forEach(({x, start, size}, i) => {
            const {child, width} = items[i];
            childBox.x1 = Math.round(box.x1 + x);
            childBox.x2 = childBox.x1 + width;
            childBox.y1 = box.y1;
            childBox.y2 = box.y2;
            child.allocate(childBox);
            clipTo(child, childBox.x1 - box.x1, width, box.get_height(), start, size);
            regions.set(child, [start, size]);
        });
        // Groups are allocated above, so their labels' boxes are current.
        for (const [ghost, {label, group, width}] of this.ghosts) {
            const region = regions.get(group);
            if (!region) {
                ghost.allocate(new Clutter.ActorBox());
                continue;
            }
            const [x, y] = origin(label, container);
            const height = label.get_allocation_box().get_height();
            childBox.x1 = x;
            childBox.x2 = x + width;
            childBox.y1 = y;
            childBox.y2 = y + height;
            ghost.allocate(childBox);
            clipTo(ghost, x - box.x1, width, height, ...region);
        }
    }
});
