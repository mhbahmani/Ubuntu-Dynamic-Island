import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';

// Media page layout: the first child is the side artwork, a square as tall as
// the page and pinned to its right edge; it never affects the page size.
// The remaining children (the player and its secondary views) fill the page.
export const SideArtLayout = GObject.registerClass(
class SideArtLayout extends Clutter.LayoutManager {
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
        if (art?.visible) {
            // The fade is baked into the pixels, so the cover stays on the
            // right (unmirrored) in either text direction.
            const side = Math.round(Math.min(width, height));
            const artBox = new Clutter.ActorBox();
            artBox.x1 = Math.round(width - side);
            artBox.x2 = artBox.x1 + side;
            artBox.y1 = 0;
            artBox.y2 = side;
            art.allocate(artBox);
        }
        const childBox = new Clutter.ActorBox();
        childBox.set_origin(0, 0);
        childBox.set_size(width, height);
        for (const child of content) if (child.visible) child.allocate(childBox);
    }
});
