import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';

// Page layout with a background image: the first child (the media cover)
// is as tall as the page at `aspect` (width / height), pinned to its right
// edge, or fills the whole page when `aspect` is 0 (the Commute map); it never
// affects the page size. The remaining children (the page and its secondary
// views) fill the page.
export const SideArtLayout = GObject.registerClass(
class SideArtLayout extends Clutter.LayoutManager {
    _init(params = {}) {
        const {aspect = 1, ...rest} = params;
        super._init(rest);
        this.aspect = aspect;
    }

    _content(container) {
        return container.get_children().slice(1).filter(child => child.visible);
    }

    vfunc_get_preferred_width(container, forHeight) {
        let minimum = 0, natural = 0;
        for (const child of this._content(container)) {
            const [min, nat] = child.get_preferred_width(forHeight);
            minimum = Math.max(minimum, min);
            natural = Math.max(natural, nat);
        }
        return [minimum, natural];
    }

    vfunc_get_preferred_height(container, forWidth) {
        let minimum = 0, natural = 0;
        for (const child of this._content(container)) {
            const [min, nat] = child.get_preferred_height(forWidth);
            minimum = Math.max(minimum, min);
            natural = Math.max(natural, nat);
        }
        return [minimum, natural];
    }

    vfunc_allocate(container, box) {
        const [art, ...content] = container.get_children();
        const width = box.get_width(), height = box.get_height();
        if (art?.visible && !this.aspect) {
            const fullBox = new Clutter.ActorBox();
            fullBox.set_origin(0, 0);
            fullBox.set_size(width, height);
            art.allocate(fullBox);
        } else if (art?.visible) {
            // The fade is baked into the pixels, so the cover stays on the
            // right (unmirrored) in either text direction.
            const artHeight = Math.round(Math.min(height, width / this.aspect));
            const artWidth = Math.round(artHeight * this.aspect);
            const artBox = new Clutter.ActorBox();
            artBox.x1 = Math.round(width - artWidth);
            artBox.x2 = artBox.x1 + artWidth;
            artBox.y1 = 0;
            artBox.y2 = artHeight;
            art.allocate(artBox);
        }
        const childBox = new Clutter.ActorBox();
        childBox.set_origin(0, 0);
        childBox.set_size(width, height);
        for (const child of content) if (child.visible) child.allocate(childBox);
    }
});

// Markers over a map image: each child is centred on its `_islandFraction`
// ({x, y} within the image, from services/route-map-model.js). A child with
// `_islandAnchor` 'left' or 'right' (a label) sits beside the point instead,
// `_islandGap` pixels away.
export const PinLayout = GObject.registerClass(
class PinLayout extends Clutter.LayoutManager {
    vfunc_get_preferred_width() { return [0, 0]; }
    vfunc_get_preferred_height() { return [0, 0]; }
    vfunc_allocate(container, box) {
        const width = box.get_width(), height = box.get_height();
        const childBox = new Clutter.ActorBox();
        for (const child of container.get_children()) {
            const fraction = child._islandFraction;
            if (!child.visible || !fraction) continue;
            const [, childWidth] = child.get_preferred_width(-1);
            const [, childHeight] = child.get_preferred_height(-1);
            const gap = child._islandGap ?? 0;
            const x = child._islandAnchor === 'right' ? fraction.x * width + gap
                : child._islandAnchor === 'left' ? fraction.x * width - gap - childWidth
                    : fraction.x * width - childWidth / 2;
            childBox.x1 = Math.round(box.x1 + x);
            childBox.y1 = Math.round(box.y1 + fraction.y * height - childHeight / 2);
            childBox.x2 = childBox.x1 + childWidth;
            childBox.y2 = childBox.y1 + childHeight;
            child.allocate(childBox);
        }
    }
});
