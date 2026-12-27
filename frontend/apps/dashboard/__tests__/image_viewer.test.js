// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { ImageViewerItem, ImageViewerModal } from "@polyfile/core/components/ImageViewerModal";
import { PREVIEW_RETRY_DELAYS_MS } from "@polyfile/core/utils/previewRetry";
import { readImageUrl } from "@polyfile/core/utils/imageViewerUrl";
import { ModalsAndBackdrop, isModalOpen, showModal } from "@polyfile/core/ui-kit/modal";

const createFsNode = (name = "image.png") => ({
  name,
  type: "file",
  mime_type: "image/png",
  download_url: `/download/${name}`,
});

const createVideoNode = (name = "clip.mp4") => ({
  name,
  type: "file",
  mime_type: "video/mp4",
  download_url: `/download/${name}`,
  preview_urls: {small: "/p/small", thumb: "/p/thumb"},
});

const createVnode = (imageCount = 1, currentIndex = 0, nodeFactory = createFsNode) => {
  const items = Array.from({ length: imageCount }, (_, i) => nodeFactory(`img${i}.png`));
  const vnode = { attrs: { currentImg: items[currentIndex], items }, state: {} };

  ImageViewerModal.oninit(vnode);

  // Provide real DOM elements so slide/pointer helpers can measure sizes.
  vnode.state.itemsEl = items.map(() => {
    const container = document.createElement("div");
    const img = document.createElement("img");
    container.appendChild(img);
    Object.defineProperty(container, "offsetHeight", { value: 1000, configurable: true });
    Object.defineProperty(container, "offsetWidth", { value: 1000, configurable: true });
    Object.defineProperty(img, "offsetHeight", { value: 500, configurable: true });
    Object.defineProperty(img, "offsetWidth", { value: 500, configurable: true });
    return container;
  });

  return vnode;
};

const DRAG_PAST_SLIDE_OFFSET = 50;

// Depth-first vnode search by a predicate (vnodes are plain objects here).
const findVnode = (vnode, predicate) => {
  if (!vnode || vnode === false) {return null}
  if (predicate(vnode)) {return vnode}
  const children = Array.isArray(vnode.children) ? vnode.children : [];
  for (const child of children) {
    const found = findVnode(child, predicate);
    if (found) {return found}
  }
  return null;
};

// Mithril splits "div.foo.bar" into a tag and a className; search by class word.
const byClass = (cls) => (vnode) => typeof vnode.attrs?.className === "string"
  && vnode.attrs.className.split(" ").includes(cls);

const triggerPointerUpWithDrag = (vnode, moveX) => {
  const event = { pointerId: 1, clientX: 0, clientY: 0 };
  vnode.state.evCache = [event];
  vnode.state.currentMove.x = moveX;
  ImageViewerModal.pointerUpEvent(vnode, event);
};

describe("ImageViewerModal", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("slide", () => {
    it("returns false and keeps the current image when there is only one image", () => {
      const vnode = createVnode(1);

      const result = ImageViewerModal.slide(vnode, true);

      expect(result).toBe(false);
      expect(vnode.state.currentImg.fs_node.name).toBe("img0.png");
      expect(vnode.state.isSliding).toBe(false);
    });

    it("returns true and starts sliding when a next image exists", () => {
      const vnode = createVnode(2, 0);

      const result = ImageViewerModal.slide(vnode, true);

      expect(result).toBe(true);
      expect(vnode.state.isSliding).toBe(true);
      expect(vnode.state.currentMove.y).toBe(0);
      expect(vnode.state.currentScale).toBe(1);
      expect(vnode.state.itemsEl[1].classList.contains("carousel-item-next")).toBe(true);
      expect(vnode.state.itemsEl[1].classList.contains("carousel-item-start")).toBe(true);
    });

    it("completes the slide when transitionend never fires", () => {
      vi.useFakeTimers();
      const vnode = createVnode(2);
      vnode.state.currentMove.x = -100;

      expect(ImageViewerModal.slide(vnode, true)).toBe(true);

      // SLIDE_FALLBACK_MS (450) covers the 0.4 s slide plus padding.
      vi.advanceTimersByTime(700);

      expect(vnode.state.isSliding).toBe(false);
      expect(vnode.state.currentImg.fs_node.name).toBe("img1.png");
      // The offset rode along the slide and must not survive it.
      expect(vnode.state.currentMove.x).toBe(0);
    });
  });

  describe("slide window", () => {
    // Media child of a .carousel-item; null when the slide sits outside the
    // current ±1 window and renders as an empty placeholder.
    const mediaOf = (slide) => {
      const children = Array.isArray(slide.children) ? slide.children : [slide.children];
      return children.find((child) => child !== null) ?? null;
    };

    const renderSlides = (vnode) => findVnode(
      ImageViewerModal.view(vnode), byClass("carousel-inner"),
    ).children;

    it("renders media only for the current slide and its neighbours", () => {
      const vnode = createVnode(5);

      const slides = renderSlides(vnode);
      expect(slides).toHaveLength(5);
      // Current img0: the window wraps around to {img4, img0, img1}.
      expect(mediaOf(slides[0]).tag).toBe(ImageViewerItem);
      expect(mediaOf(slides[1]).attrs.image.fs_node.name).toBe("img1.png");
      expect(mediaOf(slides[2])).toBeNull();
      expect(mediaOf(slides[3])).toBeNull();
      expect(mediaOf(slides[4]).attrs.image.fs_node.name).toBe("img4.png");
    });

    it("renders every slide when the listing fits the window", () => {
      const vnode = createVnode(3);

      expect(renderSlides(vnode).every((slide) => mediaOf(slide) !== null)).toBe(true);
    });

    it("keeps the incoming slide loaded while the animation runs", () => {
      const vnode = createVnode(5);
      expect(ImageViewerModal.slide(vnode, true)).toBe(true);

      // Mid-slide currentImg is still img0: img1 stays inside its window.
      expect(mediaOf(renderSlides(vnode)[1])).not.toBeNull();
    });

    it("shifts the window with the completed slide", () => {
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      const vnode = createVnode(5);
      ImageViewerModal.slide(vnode, true);

      // Reduced motion makes the slide synchronous: current img1 -> {img0..img2}.
      const slides = renderSlides(vnode);
      expect(mediaOf(slides[0])).not.toBeNull();
      expect(mediaOf(slides[2])).not.toBeNull();
      expect(mediaOf(slides[3])).toBeNull();
      expect(mediaOf(slides[4])).toBeNull();
    });
  });

  describe("pointerUpEvent", () => {
    it("resets horizontal move when a single image is dragged past the slide offset", () => {
      const vnode = createVnode(1);

      triggerPointerUpWithDrag(vnode, DRAG_PAST_SLIDE_OFFSET);

      expect(vnode.state.currentMove.x).toBe(0);
    });

    it("keeps the drag offset riding along the slide for multiple images", () => {
      const vnode = createVnode(2);

      triggerPointerUpWithDrag(vnode, DRAG_PAST_SLIDE_OFFSET);

      // Resetting the offset in slide() would snap the image back to center
      // against the carousel transition; completeSlide clears it at the end.
      expect(vnode.state.currentMove.x).toBe(DRAG_PAST_SLIDE_OFFSET);
      expect(vnode.state.isSliding).toBe(true);
    });

    it("keeps the pan of a zoomed image that overflows horizontally but fits vertically", () => {
      const vnode = createVnode(1);
      // Landscape preview (800x300) in a 1000x1000 box: at scale 2 the scaled
      // width overflows (1600 > 1000) while the height still fits (600 <= 1000).
      // The pan is legitimate and must survive the release.
      const img = vnode.state.itemsEl[0].querySelector("img");
      Object.defineProperty(img, "offsetWidth", { value: 800, configurable: true });
      Object.defineProperty(img, "offsetHeight", { value: 300, configurable: true });
      vnode.state.currentScale = 2;
      vnode.state.wasZoomed = true;

      triggerPointerUpWithDrag(vnode, 200);

      expect(vnode.state.currentMove.x).toBe(200);
    });

    it("re-centres a zoomed image that does not overflow horizontally", () => {
      const vnode = createVnode(1);
      // Default 500x500 stubs: at scale 1.5 both axes fit (750 <= 1000), so a
      // leftover pan offset snaps back to center.
      vnode.state.currentScale = 1.5;
      vnode.state.wasZoomed = true;

      triggerPointerUpWithDrag(vnode, 200);

      expect(vnode.state.currentMove.x).toBe(0);
    });

    it("clamps a drag to the visible edge when the zoomed image overflows horizontally", () => {
      const vnode = createVnode(1);
      // Landscape preview (800x300) in a 1000x1000 box at scale 2: the scaled
      // width overflows (1600 > 1000) while the height still fits, so the pan
      // must not drag past the edge.
      const img = vnode.state.itemsEl[0].querySelector("img");
      Object.defineProperty(img, "offsetWidth", { value: 800, configurable: true });
      Object.defineProperty(img, "offsetHeight", { value: 300, configurable: true });
      vnode.state.currentScale = 2;

      const ev = (id, x) => ({pointerId: id, clientX: x, clientY: 0, timeStamp: 0});
      ImageViewerModal.pointerDownEvent(vnode, ev(1, 0));
      ImageViewerModal.pointerMoveEvent(vnode, ev(1, 600));

      // (1600 - 1000) / 2: the pan stops at the right edge.
      expect(vnode.state.currentMove.x).toBe(300);
    });
  });

  describe("drag interrupted by a slide", () => {
    it("re-anchors a finger that stayed down through the slide", () => {
      const vnode = createVnode(2);
      const ev = (id, x) => ({pointerId: id, clientX: x, clientY: 0, timeStamp: 0});

      // Swipe 1: drag past the slide offset and release.
      ImageViewerModal.pointerDownEvent(vnode, ev(1, 0));
      ImageViewerModal.pointerMoveEvent(vnode, ev(1, -50));
      ImageViewerModal.pointerUpEvent(vnode, ev(1, -50));
      expect(vnode.state.isSliding).toBe(true);
      // The offset rides along the slide instead of snapping back.
      expect(vnode.state.currentMove.x).toBe(-50);

      // Swipe 2's finger lands mid-slide and moves a little.
      ImageViewerModal.pointerDownEvent(vnode, ev(2, 0));
      ImageViewerModal.pointerMoveEvent(vnode, ev(2, -10));

      // Slide 1 completes: the new image is centered, but the finger never lifted.
      ImageViewerModal.completeSlide(vnode, vnode.state.images[1]);
      expect(vnode.state.currentMove.x).toBe(0);

      // The next move re-anchors instead of replaying the stale -50 baseline.
      ImageViewerModal.pointerMoveEvent(vnode, ev(2, -30));
      expect(vnode.state.currentMove.x).toBe(0);

      // A small drag from the re-anchor point pans normally.
      ImageViewerModal.pointerMoveEvent(vnode, ev(2, -40));
      expect(vnode.state.currentMove.x).toBe(-10);

      // Below the slide threshold: no accidental second slide.
      ImageViewerModal.pointerUpEvent(vnode, ev(2, -40));
      expect(vnode.state.isSliding).toBe(false);
    });

    it("does not swallow the first move of a drag that starts after the slide", () => {
      const vnode = createVnode(2);
      const ev = (id, x) => ({pointerId: id, clientX: x, clientY: 0, timeStamp: 0});

      // Swipe 1 completes while no finger is down.
      ImageViewerModal.pointerDownEvent(vnode, ev(1, 0));
      ImageViewerModal.pointerMoveEvent(vnode, ev(1, -50));
      ImageViewerModal.pointerUpEvent(vnode, ev(1, -50));
      ImageViewerModal.completeSlide(vnode, vnode.state.images[1]);
      // The slide leaves the flag behind; it only matters for a finger that
      // was down during the slide.
      expect(vnode.state.dragInterrupted).toBe(true);

      // Swipe 2 starts after the slide: the flag is dropped and the first
      // move counts in full.
      ImageViewerModal.pointerDownEvent(vnode, ev(2, 0));
      expect(vnode.state.dragInterrupted).toBe(false);
      ImageViewerModal.pointerMoveEvent(vnode, ev(2, -20));
      expect(vnode.state.currentMove.x).toBe(-20);
    });
  });

  describe("queued slides", () => {
    it("slides immediately while nothing is in flight", () => {
      const vnode = createVnode(2, 0);

      expect(ImageViewerModal.requestSlide(vnode, true)).toBe(true);
      expect(vnode.state.isSliding).toBe(true);
      expect(vnode.state.pendingSlide).toBe(null);
    });

    it("keeps only the latest direction in the single queue slot", () => {
      const vnode = createVnode(3, 0);
      ImageViewerModal.slide(vnode, true);

      ImageViewerModal.requestSlide(vnode, true);
      ImageViewerModal.requestSlide(vnode, false);

      expect(vnode.state.isSliding).toBe(true);
      expect(vnode.state.pendingSlide).toBe(false);
    });

    it("starts the queued slide as soon as the current one completes", () => {
      vi.useFakeTimers();
      const vnode = createVnode(3, 0);
      ImageViewerModal.slide(vnode, true);
      ImageViewerModal.requestSlide(vnode, true);
      expect(vnode.state.pendingSlide).toBe(true);

      ImageViewerModal.completeSlide(vnode, vnode.state.images[1]);

      // The drain waits for the next task, not for a redraw frame.
      expect(vnode.state.pendingSlide).toBe(null);
      vi.advanceTimersByTime(0);

      // No dead time between animations: the second slide is in flight.
      expect(vnode.state.isSliding).toBe(true);
      expect(vnode.state.slideTarget).toBe(vnode.state.images[2]);

      vi.advanceTimersByTime(700);
      expect(vnode.state.currentImg.fs_node.name).toBe("img2.png");
      expect(vnode.state.isSliding).toBe(false);
    });

    it("ignores a stale transitionend from the outgoing item during the drain", () => {
      vi.useFakeTimers();
      const vnode = createVnode(2, 0);
      ImageViewerModal.slide(vnode, true);
      // Queue the reverse direction: the drained slide animates back toward
      // the image the finished slide just sent out.
      ImageViewerModal.requestSlide(vnode, false);

      ImageViewerModal.completeSlide(vnode, vnode.state.images[1]);
      expect(vnode.state.pendingSlide).toBe(null);

      // The outgoing item's transitionend is still in flight. It must not
      // complete the drained slide even though that slide targets the same
      // image (a two-item carousel).
      const target = document.createElement("div");
      target.className = "carousel-item";
      ImageViewerModal.imgTransitionEnd(
        vnode,
        vnode.state.images[0],
        {propertyName: "transform", target},
      );
      expect(vnode.state.isSliding).toBe(false);
      expect(vnode.state.currentImg.fs_node.name).toBe("img1.png");

      vi.advanceTimersByTime(0);
      expect(vnode.state.isSliding).toBe(true);
      expect(vnode.state.slideTarget).toBe(vnode.state.images[0]);

      vi.advanceTimersByTime(700);
      expect(vnode.state.currentImg.fs_node.name).toBe("img0.png");
      expect(vnode.state.isSliding).toBe(false);
    });

    it("ignores a transitionend from an image that is not the slide target", () => {
      const vnode = createVnode(2, 0);
      ImageViewerModal.slide(vnode, true);

      const target = document.createElement("div");
      target.className = "carousel-item";
      const ev = {propertyName: "transform", target};

      // The outgoing item's late event must not complete a different slide
      // (isSliding is true again while a queued slide is draining).
      ImageViewerModal.imgTransitionEnd(vnode, vnode.state.images[0], ev);
      expect(vnode.state.isSliding).toBe(true);

      ImageViewerModal.imgTransitionEnd(vnode, vnode.state.images[1], ev);
      expect(vnode.state.isSliding).toBe(false);
      expect(vnode.state.currentImg.fs_node.name).toBe("img1.png");
    });

    it("queues a swipe that finishes while a slide is in flight", () => {
      const vnode = createVnode(3, 0);
      const ev = (id, x) => ({pointerId: id, clientX: x, clientY: 0, timeStamp: 0});

      // Swipe 1: img0 -> img1.
      ImageViewerModal.pointerDownEvent(vnode, ev(1, 0));
      ImageViewerModal.pointerMoveEvent(vnode, ev(1, -50));
      ImageViewerModal.pointerUpEvent(vnode, ev(1, -50));
      expect(vnode.state.isSliding).toBe(true);

      // A second swipe in the same direction lands mid-slide.
      ImageViewerModal.pointerDownEvent(vnode, ev(2, 0));
      ImageViewerModal.pointerMoveEvent(vnode, ev(2, -80));
      ImageViewerModal.pointerUpEvent(vnode, ev(2, -80));

      expect(vnode.state.pendingSlide).toBe(true);
    });

    it("ignores the trailing pointerleave of a touch that already slid", () => {
      const vnode = createVnode(3, 0);
      const ev = (id, x, type = "pointerup") => ({
        pointerId: id, clientX: x, clientY: 0, timeStamp: 0, type,
      });

      // Swipe 1: img0 -> img1, the finger lifts.
      ImageViewerModal.pointerDownEvent(vnode, ev(1, 0));
      ImageViewerModal.pointerMoveEvent(vnode, ev(1, -50));
      ImageViewerModal.pointerUpEvent(vnode, ev(1, -50));
      expect(vnode.state.isSliding).toBe(true);

      // Touch pointers fire pointerleave right after pointerup: it must not
      // queue a second slide for the same gesture.
      ImageViewerModal.pointerUpEvent(vnode, ev(1, -50, "pointerleave"));
      expect(vnode.state.pendingSlide).toBe(null);
    });

    it("queues a keyboard press that lands mid-slide", () => {
      const vnode = createVnode(3, 0);
      ImageViewerModal.oncreate(vnode);

      try {
        ImageViewerModal.arrowSlide(vnode, true, {preventDefault: vi.fn()});
        expect(vnode.state.isSliding).toBe(true);

        ImageViewerModal.arrowSlide(vnode, true, {preventDefault: vi.fn()});
        expect(vnode.state.pendingSlide).toBe(true);
      } finally {
        ImageViewerModal.onremove(vnode);
      }
    });
  });

  describe("video poster", () => {
    // Depth-first search for the first vnode carrying an inline transform.
    const findTransform = (vnode) => {
      if (!vnode || typeof vnode !== "object") {return null}
      const style = vnode.attrs?.style;
      if (style && style.transform) {return style.transform}
      const children = Array.isArray(vnode.children) ? vnode.children : [];
      for (const child of children) {
        const found = findTransform(child);
        if (found) {return found}
      }
      return null;
    };

    it("binds the swipe offset to the poster block even without a preview image", () => {
      // A video without preview_urls renders the poster block with no <img>.
      const image = {
        is_valid: true,
        is_video: true,
        is_video_playing: false,
        fs_node: {name: "clip.mp4", mime_type: "video/mp4", download_url: "/d"},
        preview_attempt: 0,
      };
      const tree = ImageViewerItem.view({attrs: {
        image,
        isActive: true,
        currentMove: {x: -120, y: 0},
        currentScale: 1,
      }});

      // The whole poster block (play button included) follows the drag.
      expect(findTransform(tree)).toBe("translate(-120px, 0px) scale(1)");
    });
  });

  describe("pinch zoom", () => {
    const pointer = (vnode, type, id, x) => ImageViewerModal[
      type === "down" ? "pointerDownEvent" : "pointerMoveEvent"
    ](vnode, {pointerId: id, clientX: x, clientY: 0, timeStamp: 0});

    it("re-arms swipes when the pinch returns to full size", () => {
      const vnode = createVnode(2);

      // Fingers spread: pinch in to 2x.
      pointer(vnode, "down", 1, 0);
      pointer(vnode, "down", 2, 0);
      pointer(vnode, "move", 1, -50);
      pointer(vnode, "move", 2, 50);
      expect(vnode.state.currentScale).toBeGreaterThan(1);
      expect(vnode.state.wasZoomed).toBe(true);

      // Fingers come back together: the zoom is cancelled.
      pointer(vnode, "move", 1, -10);
      pointer(vnode, "move", 2, 10);
      expect(vnode.state.currentScale).toBe(1);
      // A stuck wasZoomed flag would block the next swipe-based slide.
      expect(vnode.state.wasZoomed).toBe(false);
    });

    it("zooms toward the midpoint of the fingers", () => {
      const vnode = createVnode(1);
      const imgEl = vnode.state.itemsEl[0].querySelector("img");
      // Rendered box: centre at (500, 500) in the viewport.
      imgEl.getBoundingClientRect = () => ({left: 0, top: 0, width: 1000, height: 1000});
      const point = (id, x, y) => ({pointerId: id, clientX: x, clientY: y, timeStamp: 0});

      // Fingers 200 px apart, their midpoint 50 px below the image centre.
      ImageViewerModal.pointerDownEvent(vnode, point(1, 400, 550));
      ImageViewerModal.pointerDownEvent(vnode, point(2, 600, 550));
      // The first move only records the distance; the second one zooms.
      ImageViewerModal.pointerMoveEvent(vnode, point(1, 400, 550));
      ImageViewerModal.pointerMoveEvent(vnode, point(2, 600, 550));

      // Spread 3x, midpoint still at (500, 550).
      ImageViewerModal.pointerMoveEvent(vnode, point(1, 200, 550));
      ImageViewerModal.pointerMoveEvent(vnode, point(2, 800, 550));

      expect(vnode.state.currentScale).toBe(3);
      // The image point under the midpoint stayed put: the pan shifted by
      // (1 - 1.5) * 50 = -25 px vertically (the horizontal shift clamps to 0
      // because at this scale the image exactly covers the container).
      expect(vnode.state.currentMove.x).toBe(0);
      expect(vnode.state.currentMove.y).toBe(-25);
    });

    it("re-anchors the remaining finger when a pinch ends with one still down", () => {
      const vnode = createVnode(1);
      const imgEl = vnode.state.itemsEl[0].querySelector("img");
      // Rendered box: centre at (500, 500) in the viewport.
      imgEl.getBoundingClientRect = () => ({left: 0, top: 0, width: 1000, height: 1000});
      const point = (id, x, y) => ({pointerId: id, clientX: x, clientY: y, timeStamp: 0});

      // Pinch out around an off-centre midpoint: the zoom moves the image to
      // (-250, -100) at scale 3 (the pan clamps to the overflow edges).
      ImageViewerModal.pointerDownEvent(vnode, point(1, 300, 550));
      ImageViewerModal.pointerDownEvent(vnode, point(2, 700, 550));
      ImageViewerModal.pointerMoveEvent(vnode, point(1, 300, 550));
      ImageViewerModal.pointerMoveEvent(vnode, point(2, 1500, 550));
      expect(vnode.state.currentScale).toBe(3);
      expect(vnode.state.currentMove.x).toBe(-250);
      expect(vnode.state.currentMove.y).toBe(-100);

      // One finger lifts; the other stays down.
      ImageViewerModal.pointerUpEvent(vnode, point(2, 1500, 550));
      expect(vnode.state.dragInterrupted).toBe(true);

      // The remaining finger's first move re-anchors instead of replaying the
      // pre-pinch baseline: no jump, the image stays where the pinch left it.
      ImageViewerModal.pointerMoveEvent(vnode, point(1, 710, 550));
      expect(vnode.state.currentMove.x).toBe(-250);
      expect(vnode.state.currentMove.y).toBe(-100);

      // A small drag from the re-anchor point pans normally.
      ImageViewerModal.pointerMoveEvent(vnode, point(1, 720, 550));
      expect(vnode.state.currentMove.x).toBe(-240);
      expect(vnode.state.currentMove.y).toBe(-100);
    });
  });

  describe("wheel zoom", () => {
    it("zooms toward the cursor instead of the image centre", () => {
      const vnode = createVnode(1);
      const imgEl = vnode.state.itemsEl[0].querySelector("img");
      // Rendered box: centre at (500, 500); the cursor sits 100 px right of it.
      imgEl.getBoundingClientRect = () => ({left: 0, top: 0, width: 1000, height: 1000});
      const wheel = (deltaY) => ImageViewerModal.wheelEvent(vnode, {
        preventDefault: vi.fn(), deltaY, clientX: 600, clientY: 500,
      });

      // Steps 1 -> 1.5 -> 2 -> 2.5. The shifts of the first two steps are
      // clamped away (the scaled image still fits the container), so the
      // surviving move equals (1 - 2.5/2) * (600 - 500) = -25 px.
      wheel(-1);
      wheel(-1);
      wheel(-1);

      expect(vnode.state.currentScale).toBe(2.5);
      expect(vnode.state.currentMove.x).toBe(-25);
      expect(vnode.state.currentMove.y).toBe(0);
      // A zoomed image must not slide away on a horizontal swipe.
      expect(vnode.state.wasZoomed).toBe(true);
    });
  });

  describe("load original on zoom", () => {
    // The stub imgs have no currentSrc, so the gate falls back to the widest
    // preview (`medium`, 1920 px): the 500 px layout renders 2000 px at
    // MAX_SCALE, past it, and 1500 px at scale 3, still inside it.
    const createPreviewNode = (name = "image.png") => ({
      ...createFsNode(name),
      preview_urls: {small: `/p/${name}/small`, medium: `/p/${name}/medium`},
    });

    const zoomTo = (vnode, scale) => ImageViewerModal.setCurrentScale(vnode, scale, 0, 0);

    const renderImageItem = (image) => ImageViewerItem.view({
      attrs: {
        image,
        currentMove: {x: 0, y: 0},
        currentScale: 1,
        isActive: true,
      },
    }).children[0];

    it("upgrades to the original when the zoom passes the widest preview", () => {
      const vnode = createVnode(1, 0, createPreviewNode);

      zoomTo(vnode, 4);

      expect(vnode.state.currentImg.original_state).toBe("loading");
    });

    it("keeps the preview while the rendered width stays inside it", () => {
      const vnode = createVnode(1, 0, createPreviewNode);

      zoomTo(vnode, 3);

      expect(vnode.state.currentImg.original_state).toBeNull();
    });

    // The gate reads the picked candidate from currentSrc; real preview URLs
    // end with /preview/<variant>/.
    const pickedSmall = (img) => Object.defineProperty(img, "currentSrc", {
      value: "/api/v1/fs-node/img0/preview/small/",
      configurable: true,
    });

    it("upgrades when the zoom passes the preview the browser picked", () => {
      const vnode = createVnode(1, 0, createPreviewNode);
      pickedSmall(vnode.state.itemsEl[0].querySelector("img"));

      // `small` (960 px) was picked; at scale 3 the 500 px layout is already
      // upscaled, even though 1500 px stays below the widest preview.
      zoomTo(vnode, 3);

      expect(vnode.state.currentImg.original_state).toBe("loading");
    });

    it("counts device pixels, not CSS pixels, on a high-density screen", () => {
      vi.stubGlobal("devicePixelRatio", 2);
      const vnode = createVnode(1, 0, createPreviewNode);
      pickedSmall(vnode.state.itemsEl[0].querySelector("img"));

      // 500 layout px * scale 2 * dpr 2 = 2000 device px, past the picked 960 px.
      zoomTo(vnode, 2);

      expect(vnode.state.currentImg.original_state).toBe("loading");
    });

    it("respects a disabled preference", () => {
      // The toggle is read by oninit when the viewer opens.
      vi.stubGlobal("localStorage", {
        getItem: () => "false",
        setItem: () => null,
      });
      const vnode = createVnode(1, 0, createPreviewNode);

      zoomTo(vnode, 4);

      expect(vnode.state.currentImg.original_state).toBeNull();
    });

    it("never upgrades a video slide", () => {
      // The video node's widest preview is `small` (960 px); scale 4 renders
      // 2000 px, well past it, but videos are never zoomed or upgraded.
      const vnode = createVnode(1, 0, createVideoNode);

      zoomTo(vnode, 4);

      expect(vnode.state.currentImg.original_state).toBeNull();
    });

    it("never cancels an in-flight upgrade and never retries a settled one", () => {
      const vnode = createVnode(1, 0, createPreviewNode);
      zoomTo(vnode, 4);
      expect(vnode.state.currentImg.original_state).toBe("loading");

      // Zooming back out never cancels an in-flight original download.
      zoomTo(vnode, 1);
      expect(vnode.state.currentImg.original_state).toBe("loading");

      // A settled upgrade is never re-triggered, in either direction.
      vnode.state.currentImg.original_state = "loaded";
      zoomTo(vnode, 4);
      expect(vnode.state.currentImg.original_state).toBe("loaded");

      vnode.state.currentImg.original_state = "failed";
      zoomTo(vnode, 4);
      expect(vnode.state.currentImg.original_state).toBe("failed");
    });

    it("shows the loading bar only while the current image upgrades", () => {
      const vnode = createVnode(1, 0, createPreviewNode);
      const barOf = () => findVnode(
        ImageViewerModal.view(vnode), byClass("image-viewer-loading-bar"),
      );

      expect(barOf()).toBeNull();
      zoomTo(vnode, 4);
      expect(barOf()).not.toBeNull();
    });

    it("empties srcset while the original is loading or already loaded", () => {
      for (const state of ["loading", "loaded"]) {
        const img = renderImageItem({
          is_valid: true,
          original_state: state,
          fs_node: createPreviewNode(),
        });

        expect(img.attrs.src).toBe("/download/image.png");
        // Empty string, not null: Mithril stringifies null on reflected
        // properties (srcset="null" would make the browser fetch it).
        expect(img.attrs.srcset).toBe("");
        expect(img.attrs.sizes).toBe("");
      }
    });

    it("marks the original loaded when the image loads", () => {
      const image = {is_valid: true, original_state: "loading", fs_node: createPreviewNode()};

      renderImageItem(image).attrs.onload();

      expect(image.original_state).toBe("loaded");
    });

    it("falls back to the preview silently when the original fails", () => {
      const image = {is_valid: true, original_state: "loading", fs_node: createPreviewNode()};
      const img = renderImageItem(image);

      img.attrs.onerror();

      expect(image.original_state).toBe("failed");
      // The failure must not burn a preview retry attempt.
      expect(image.is_valid).toBe(true);
      expect(renderImageItem(image).attrs.srcset).toContain("960w");
    });
  });

  describe("overlay autohide", () => {
    // OVERLAY_IDLE_MS lives in the component; the value is mirrored here.
    const OVERLAY_IDLE_MS = 3000;

    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("hides the overlay after idle and restarts the timer on wake", () => {
      const vnode = createVnode(1);
      ImageViewerModal.restartOverlayTimer(vnode);

      expect(vnode.state.overlayIdle).toBe(false);
      vi.advanceTimersByTime(OVERLAY_IDLE_MS - 1);
      expect(vnode.state.overlayIdle).toBe(false);
      vi.advanceTimersByTime(1);
      expect(vnode.state.overlayIdle).toBe(true);

      // Pointer input wakes it and starts a fresh idle window.
      ImageViewerModal.pointerDownEvent(vnode, {pointerId: 1, clientX: 0, clientY: 0, timeStamp: 0});
      expect(vnode.state.overlayIdle).toBe(false);
      vi.advanceTimersByTime(OVERLAY_IDLE_MS);
      expect(vnode.state.overlayIdle).toBe(true);
    });

    it("wakes the overlay from wheel and slide input", () => {
      const wheelVnode = createVnode(1);
      wheelVnode.state.overlayIdle = true;
      ImageViewerModal.wheelEvent(wheelVnode, {preventDefault: vi.fn(), deltaY: -1, clientX: 0, clientY: 0});
      expect(wheelVnode.state.overlayIdle).toBe(false);

      const slideVnode = createVnode(2);
      slideVnode.state.overlayIdle = true;
      ImageViewerModal.requestSlide(slideVnode, true);
      expect(slideVnode.state.overlayIdle).toBe(false);
    });

    it("marks the header hidden while idle or zoomed", () => {
      const vnode = createVnode(1);
      const headerClassName = () => findVnode(
        ImageViewerModal.view(vnode), byClass("modal-header"),
      ).attrs.className;

      expect(headerClassName()).not.toContain("overlay-hidden");

      vnode.state.overlayIdle = true;
      expect(headerClassName()).toContain("overlay-hidden");

      vnode.state.overlayIdle = false;
      vnode.state.currentScale = 2;
      expect(headerClassName()).toContain("overlay-hidden");
    });
  });

  describe("arrow key navigation", () => {
    // Reduced motion makes slides synchronous: currentImg flips immediately.
    // tinykeys drops events without a `code`, so both fields are required.
    const pressKey = (key) => window.dispatchEvent(new KeyboardEvent("keydown", {
      key, code: key, bubbles: true, cancelable: true,
    }));

    it("slides to the next and previous image on ArrowRight/ArrowLeft", () => {
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      const vnode = createVnode(2, 0);
      ImageViewerModal.oncreate(vnode);

      try {
        vnode.state.currentMove.x = -100;
        vnode.state.wasZoomed = true;
        pressKey("ArrowRight");
        expect(vnode.state.currentImg.fs_node.name).toBe("img1.png");
        // The synchronous path never sees transitionend: slide() must clear
        // the drag offset and the zoom flag itself.
        expect(vnode.state.currentMove.x).toBe(0);
        expect(vnode.state.wasZoomed).toBe(false);

        pressKey("ArrowLeft");
        expect(vnode.state.currentImg.fs_node.name).toBe("img0.png");
      } finally {
        ImageViewerModal.onremove(vnode);
      }
    });

    it("stops responding to arrows once the modal is removed", () => {
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      const vnode = createVnode(2, 0);
      ImageViewerModal.oncreate(vnode);
      ImageViewerModal.onremove(vnode);

      pressKey("ArrowRight");

      expect(vnode.state.currentImg.fs_node.name).toBe("img0.png");
    });
  });

  describe("video slides", () => {
    it("marks video nodes as valid video media", () => {
      const vnode = createVnode(1, 0, createVideoNode);

      expect(vnode.state.images[0].is_valid).toBe(true);
      expect(vnode.state.images[0].is_video).toBe(true);
      expect(vnode.state.images[0].is_video_playing).toBe(false);
      expect(vnode.state.currentImg.is_video).toBe(true);
    });

    it("keeps non-video nodes out of the video branch", () => {
      const vnode = createVnode(1, 0, createFsNode);

      expect(vnode.state.images[0].is_video).toBe(false);
    });

    const renderSlide = (image, extraAttrs = {}) => ImageViewerItem.view({
      attrs: {
        image,
        currentMove: {x: 0, y: 0},
        currentScale: 1,
        isActive: true,
        ...extraAttrs,
      },
    });

    const renderVideoSlide = (image) => renderSlide(image).children[0];
    // The transport bar is the second slide child; it renders for every
    // playing video (there are no native controls anywhere).
    const renderVideoControls = (image, extraAttrs = {}) =>
      renderSlide(image, extraAttrs).children[1];

    const createVideoImage = () => ({
      is_valid: true,
      is_video: true,
      is_video_playing: false,
      // The component constructor always sets it; the <video> vnode keys off it.
      url_version: 0,
      fs_node: createVideoNode(),
    });

    it("renders a poster with a play button instead of a video element", () => {
      const root = document.createElement("div");
      m.render(root, renderVideoSlide(createVideoImage()));

      expect(root.querySelector("video")).toBeNull();
      expect(root.querySelector("img").getAttribute("src")).toBe("/p/small");
      expect(root.querySelector("button .fa-play")).not.toBeNull();
    });

    it("falls back to the thumbnail poster when no small preview exists", () => {
      const image = {
        ...createVideoImage(),
        fs_node: {...createVideoNode(), preview_urls: {thumb: "/p/thumb"}},
      };

      expect(renderVideoSlide(image).children[0].attrs.src).toBe("/p/thumb");
    });

    it("creates the video element with autoplay after the play button is clicked", () => {
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const image = createVideoImage();

      renderVideoSlide(image).children[1].attrs.onclick({preventDefault: vi.fn()});

      expect(image.is_video_playing).toBe(true);

      const video = renderVideoSlide(image);
      expect(video.tag).toBe("video");
      expect(video.attrs.src).toBe("/download/clip.mp4");
      // No native controls anywhere: the custom transport bar is the only UI.
      expect(video.attrs.controls).toBeUndefined();
      expect(video.attrs.autoplay).toBe(true);
    });

    it("marks the slide invalid on video error", () => {
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const image = {...createVideoImage(), is_video_playing: true};

      renderVideoSlide(image).attrs.onerror();

      expect(image.is_valid).toBe(false);
    });

    it("does not scale a playing video with the wheel", () => {
      const vnode = createVnode(1, 0, createVideoNode);
      vnode.state.images[0].is_video_playing = true;
      const ev = {preventDefault: vi.fn(), deltaY: -100};

      ImageViewerModal.wheelEvent(vnode, ev);

      expect(vnode.state.currentScale).toBe(1);
    });

    it("does not scale the video poster with the wheel", () => {
      const vnode = createVnode(1, 0, createVideoNode);
      const ev = {preventDefault: vi.fn(), deltaY: -100};

      ImageViewerModal.wheelEvent(vnode, ev);

      expect(vnode.state.currentScale).toBe(1);
    });

    it("tracks the paused state from the player events", () => {
      const image = {...createVideoImage(), is_video_playing: true};

      const video = renderVideoSlide(image);
      video.attrs.onpause();
      expect(image.is_video_paused).toBe(true);
      video.attrs.onplay();
      expect(image.is_video_paused).toBe(false);
      // Playback end pauses the element without a pause event.
      video.attrs.onended();
      expect(image.is_video_paused).toBe(true);
    });

    it("starts paused when autoplay is blocked on create", () => {
      const image = {...createVideoImage(), is_video_playing: true};

      const video = renderVideoSlide(image);
      video.attrs.oncreate({dom: {paused: true, volume: 1, muted: false}});

      expect(image.is_video_paused).toBe(true);
    });

    it("swipes a paused video past the slide offset", () => {
      const vnode = createVnode(2, 0, createVideoNode);
      Object.assign(vnode.state.images[0], {is_video_playing: true, is_video_paused: true});

      triggerPointerUpWithDrag(vnode, DRAG_PAST_SLIDE_OFFSET);

      expect(vnode.state.isSliding).toBe(true);
    });

    it("keeps the drag in place on a playing video", () => {
      const vnode = createVnode(2, 0, createVideoNode);
      Object.assign(vnode.state.images[0], {is_video_playing: true, is_video_paused: false});

      triggerPointerUpWithDrag(vnode, DRAG_PAST_SLIDE_OFFSET);

      expect(vnode.state.currentMove.x).toBe(DRAG_PAST_SLIDE_OFFSET);
      expect(vnode.state.isSliding).toBe(false);
    });

    const panBy = (vnode, dx) => {
      const down = {pointerId: 1, clientX: 100, clientY: 100};
      ImageViewerModal.pointerDownEvent(vnode, down);
      ImageViewerModal.pointerMoveEvent(vnode, {...down, clientX: 100 + dx});
    };

    it("pans a paused video with the pointer", () => {
      const vnode = createVnode(2, 0, createVideoNode);
      Object.assign(vnode.state.images[0], {is_video_playing: true, is_video_paused: true});

      panBy(vnode, 40);

      expect(vnode.state.currentMove.x).toBe(40);
    });

    it("ignores the pointer on a playing video", () => {
      const vnode = createVnode(2, 0, createVideoNode);
      Object.assign(vnode.state.images[0], {is_video_playing: true, is_video_paused: false});

      panBy(vnode, 40);

      expect(vnode.state.currentMove.x).toBe(0);
    });

    it("stops the video when the slide leaves it", () => {
      const vnode = createVnode(2, 0, createVideoNode);
      Object.assign(vnode.state.images[0], {is_video_playing: true, is_video_paused: true});

      ImageViewerModal.slide(vnode, true);

      expect(vnode.state.images[0].is_video_playing).toBe(false);
      expect(vnode.state.images[0].is_video_paused).toBe(false);
    });

    // Production DOM: carousel-item > .d-flex wrapper > <video>. The helper
    // mirrors that shape so getCurrentImgEl resolves the same way.
    const mountVideoEl = (vnode, paused) => {
      const [container] = vnode.state.itemsEl;
      const wrapper = document.createElement("div");
      const video = document.createElement("video");
      Object.defineProperty(video, "paused", {value: paused, configurable: true});
      video.play = vi.fn(() => Promise.resolve());
      video.pause = vi.fn();
      wrapper.appendChild(video);
      container.replaceChild(wrapper, container.firstChild);
      return video;
    };

    const createPlayingVideoVnode = (paused) => {
      const vnode = createVnode(1, 0, createVideoNode);
      Object.assign(vnode.state.images[0], {is_video_playing: true, is_video_paused: paused});
      return vnode;
    };

    const tapVideo = (vnode, {dx = 2, dt = 100, type = "pointerup"} = {}) => {
      ImageViewerModal.pointerDownEvent(vnode, {
        pointerId: 1, clientX: 100, clientY: 100, timeStamp: 1000,
      });
      ImageViewerModal.pointerUpEvent(vnode, {
        pointerId: 1, type, clientX: 100 + dx, clientY: 100, timeStamp: 1000 + dt,
      });
    };

    it("never sets native video controls on the element", () => {
      const image = {...createVideoImage(), is_video_playing: true};

      expect(renderVideoSlide(image).attrs.controls).toBeUndefined();
    });

    it("pauses a playing video on tap", () => {
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode);

      expect(video.pause).toHaveBeenCalledTimes(1);
      expect(video.play).not.toHaveBeenCalled();
    });

    it("resumes a paused video on tap", () => {
      const vnode = createPlayingVideoVnode(true);
      const video = mountVideoEl(vnode, true);

      tapVideo(vnode);

      expect(video.play).toHaveBeenCalledTimes(1);
      expect(video.pause).not.toHaveBeenCalled();
    });

    it("does not toggle playback for a drag instead of a tap", () => {
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode, {dx: DRAG_PAST_SLIDE_OFFSET});

      expect(video.pause).not.toHaveBeenCalled();
      expect(video.play).not.toHaveBeenCalled();
    });

    it("does not toggle on a slow press", () => {
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode, {dt: 1000});

      expect(video.pause).not.toHaveBeenCalled();
      expect(video.play).not.toHaveBeenCalled();
    });

    it("toggles playback on tap for fine pointers too", () => {
      // Default matchMedia stub: (pointer: coarse) does not match. The tap
      // toggle no longer depends on the pointer type.
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode);

      expect(video.pause).toHaveBeenCalledTimes(1);
      expect(video.play).not.toHaveBeenCalled();
    });

    it("toggles only once when the touch ends with pointerup plus pointerleave", () => {
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      ImageViewerModal.pointerDownEvent(vnode, {
        pointerId: 1, clientX: 100, clientY: 100, timeStamp: 1000,
      });
      ImageViewerModal.pointerUpEvent(vnode, {
        pointerId: 1, type: "pointerup", clientX: 102, clientY: 100, timeStamp: 1050,
      });
      ImageViewerModal.pointerUpEvent(vnode, {
        pointerId: 1, type: "pointerleave", clientX: 102, clientY: 100, timeStamp: 1051,
      });

      expect(video.pause).toHaveBeenCalledTimes(1);
      expect(video.play).not.toHaveBeenCalled();
    });

    it("renders the transport bar while playing, on any pointer type", () => {
      const image = {...createVideoImage(), is_video_playing: true};

      expect(renderVideoControls(image).attrs.className).toContain("video-controls");
    });

    it("leaves the transport bar away before playback starts", () => {
      const image = createVideoImage();

      expect(renderVideoControls(image)).toBeUndefined();
    });

    it("keeps transport bar gestures away from the carousel", () => {
      const image = {...createVideoImage(), is_video_playing: true};
      const controls = renderVideoControls(image);
      const stopPropagation = vi.fn();

      controls.attrs.onpointerdown({stopPropagation});
      controls.attrs.onpointermove({stopPropagation});
      controls.attrs.onpointerup({stopPropagation});

      expect(stopPropagation).toHaveBeenCalledTimes(3);
    });

    it("wakes the overlay from a transport bar gesture", () => {
      const onActivity = vi.fn();
      const image = {...createVideoImage(), is_video_playing: true};
      const controls = renderVideoControls(image, {onActivity});

      controls.attrs.onpointerdown({stopPropagation: vi.fn()});

      expect(onActivity).toHaveBeenCalledTimes(1);
    });

    it("pauses playback from the transport bar button", () => {
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      // Real elements flip `paused` synchronously; the mock must too.
      const videoEl = {
        paused: false,
        play: vi.fn(() => {videoEl.paused = false; return Promise.resolve()}),
        pause: vi.fn(() => {videoEl.paused = true}),
      };
      const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl};
      const button = findVnode(renderVideoControls(image), byClass("video-ctrl-btn"));

      button.attrs.onclick();

      expect(videoEl.pause).toHaveBeenCalledTimes(1);
      expect(image.is_video_paused).toBe(true);
    });

    it("resumes playback from the transport bar button when paused", () => {
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const videoEl = {
        paused: true,
        play: vi.fn(() => {videoEl.paused = false; return Promise.resolve()}),
        pause: vi.fn(() => {videoEl.paused = true}),
      };
      const image = {...createVideoImage(), is_video_playing: true, is_video_paused: true, video_el: videoEl};
      const button = findVnode(renderVideoControls(image),
        (vnode) => byClass("video-ctrl-btn")(vnode) && vnode.attrs["aria-label"] === "Play");

      button.attrs.onclick();

      expect(videoEl.play).toHaveBeenCalledTimes(1);
      expect(image.is_video_paused).toBe(false);
    });

    it("seeks the player from the progress bar", () => {
      const videoEl = {currentTime: 0};
      const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl, duration: 100};
      const bar = findVnode(renderVideoControls(image), byClass("video-progress"));
      const barEl = document.createElement("div");
      barEl.getBoundingClientRect = () => ({left: 0, width: 200});
      barEl.setPointerCapture = vi.fn();
      barEl.hasPointerCapture = () => true;
      const ev = {stopPropagation: vi.fn(), currentTarget: barEl, clientX: 50, pointerId: 1};

      bar.attrs.onpointerdown(ev);
      expect(videoEl.currentTime).toBe(25);

      // Dragging keeps seeking while the pointer is captured by the bar.
      ev.clientX = 150;
      bar.attrs.onpointermove(ev);
      expect(videoEl.currentTime).toBe(75);
    });

    it("drives the player volume from the slider", () => {
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const videoEl = {volume: 1, muted: false};
      const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl};
      const slider = findVnode(renderVideoControls(image), byClass("video-volume"));

      slider.attrs.oninput({target: {value: "0.4"}});

      expect(videoEl.volume).toBe(0.4);
      expect(image.volume).toBe(0.4);
    });

    it("mutes the player from the mute button", () => {
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const videoEl = {muted: false, volume: 0.8};
      const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl, volume: 0.8};
      const button = findVnode(renderVideoControls(image),
        (vnode) => byClass("video-ctrl-btn")(vnode) && vnode.attrs["aria-label"] === "Mute");

      button.attrs.onclick();

      expect(videoEl.muted).toBe(true);
      expect(image.muted).toBe(true);
    });

    it("fullscreens the slide from the transport bar button", () => {
      const requestFullscreen = vi.fn();
      const slideEl = {requestFullscreen};
      const videoEl = {closest: vi.fn(() => slideEl)};
      const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl};
      const button = findVnode(renderVideoControls(image),
        (vnode) => byClass("video-ctrl-btn")(vnode) && vnode.attrs["aria-label"] === "Fullscreen");

      button.attrs.onclick();

      // The slide goes fullscreen, not the <video>: the transport bar is a
      // sibling of the element and must stay visible.
      expect(videoEl.closest).toHaveBeenCalledWith(".carousel-item");
      expect(requestFullscreen).toHaveBeenCalledTimes(1);
    });

    it("exits fullscreen when the document is already fullscreen", () => {
      const requestFullscreen = vi.fn();
      // Fullscreen API is missing from jsdom: install the stubs the button reads.
      const exitFullscreen = vi.fn(() => Promise.resolve());
      Object.defineProperty(document, "exitFullscreen", {
        value: exitFullscreen, configurable: true,
      });
      Object.defineProperty(document, "fullscreenElement", {
        value: document.createElement("div"), configurable: true,
      });
      try {
        const videoEl = {closest: vi.fn(() => ({requestFullscreen}))};
        const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl};
        const button = findVnode(renderVideoControls(image),
          (vnode) => byClass("video-ctrl-btn")(vnode) && vnode.attrs["aria-label"] === "Fullscreen");

        button.attrs.onclick();

        expect(exitFullscreen).toHaveBeenCalledTimes(1);
        expect(requestFullscreen).not.toHaveBeenCalled();
      } finally {
        delete document.fullscreenElement;
        delete document.exitFullscreen;
      }
    });
  });

  describe("expired signed URLs", () => {
    const videoImage = () => ({
      is_valid: true,
      is_video: true,
      is_video_playing: true,
      urls_refreshed: false,
      url_version: 0,
      resume_time: null,
      fs_node: {
        id: "node-1",
        name: "clip.mp4",
        type: "file",
        mime_type: "video/mp4",
        download_url: "/d/old.mp4",
        preview_urls: {},
      },
    });

    const renderSlide = (image, onUrlsExpired) => ImageViewerItem.view({
      attrs: {
        image,
        currentMove: {x: 0, y: 0},
        currentScale: 1,
        isActive: true,
        onUrlsExpired,
      },
    }).children[0];

    beforeEach(() => {
      vi.spyOn(m, "redraw").mockImplementation(() => null);
    });

    it("refetches the listing once and resumes the video with the fresh URL", async () => {
      const image = videoImage();
      const fresh = {...image.fs_node, download_url: "/d/new.mp4"};
      const onUrlsExpired = vi.fn(() => Promise.resolve([fresh]));

      renderSlide(image, onUrlsExpired).attrs.onerror({target: {currentTime: 42}});
      await Promise.resolve();

      expect(onUrlsExpired).toHaveBeenCalledTimes(1);
      expect(image.fs_node.download_url).toBe("/d/new.mp4");
      expect(image.resume_time).toBe(42);
      expect(image.url_version).toBe(1);

      // The rebuilt element resumes where playback stopped.
      const dom = {currentTime: 0, play: vi.fn(() => Promise.resolve())};
      renderSlide(image).attrs.oncreate({dom});
      expect(dom.currentTime).toBe(42);
      expect(dom.play).toHaveBeenCalledTimes(1);
      expect(image.resume_time).toBe(null);
    });

    it("does not refetch twice when the refreshed URL fails again", () => {
      const image = {...videoImage(), urls_refreshed: true};
      const onUrlsExpired = vi.fn(() => Promise.resolve([]));

      renderSlide(image, onUrlsExpired).attrs.onerror();

      expect(onUrlsExpired).not.toHaveBeenCalled();
      expect(image.is_valid).toBe(false);
    });

    it("shows the download card when the node is gone from the fresh listing", async () => {
      const image = videoImage();
      const onUrlsExpired = vi.fn(() => Promise.resolve([]));

      renderSlide(image, onUrlsExpired).attrs.onerror();
      await Promise.resolve();

      expect(image.is_valid).toBe(false);
      expect(image.url_version).toBe(0);
    });

    it("shows the download card when the refetch fails", async () => {
      const image = videoImage();
      const onUrlsExpired = vi.fn(() => Promise.reject(new Error("network")));

      renderSlide(image, onUrlsExpired).attrs.onerror();
      await Promise.resolve();
      await Promise.resolve();

      expect(image.is_valid).toBe(false);
    });
  });

  describe("responsive previews", () => {
    const renderImage = (fsNode) => {
      const vnode = ImageViewerItem.view({
        attrs: {
          image: {is_valid: true, fs_node: fsNode},
          currentMove: {x: 0, y: 0},
          currentScale: 1,
          isActive: true,
        },
      });
      return vnode.children[0];
    };

    it("builds a srcset from the preview variants and keeps full size as fallback", () => {
      const img = renderImage({
        name: "img.png",
        mime_type: "image/png",
        download_url: "/download/img.png",
        preview_urls: {
          thumb: "/p/thumb",
          small: "/p/small",
          medium: "/p/medium",
          large: "/p/large",
        },
      });

      expect(img.attrs.src).toBe("/download/img.png");
      expect(img.attrs.srcset).toBe("/p/small 960w, /p/medium 1920w, /p/large 3840w");
      expect(img.attrs.sizes).toBe("100vw");
    });

    it("uses an empty srcset when the node has no previews", () => {
      const img = renderImage({
        name: "img.png",
        mime_type: "image/png",
        download_url: "/download/img.png",
        preview_urls: {},
      });

      expect(img.attrs.src).toBe("/download/img.png");
      // Empty string, never null: null becomes the literal "null" on this
      // reflected property and the browser fetches it as a relative URL.
      expect(img.attrs.srcset).toBe("");
      expect(img.attrs.sizes).toBe("");
    });

    it("retries a locked preview with growing delays before falling back", () => {
      vi.useFakeTimers();
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const image = {
        is_valid: true,
        fs_node: {
          name: "img.png",
          mime_type: "image/png",
          download_url: "/download/img.png",
          preview_urls: {
            small: "/p/small",
            medium: "/p/medium",
            large: "/p/large",
          },
        },
        preview_attempt: 0,
        retry_timer: null,
      };
      const viewImage = () => ImageViewerItem.view({
        attrs: {
          image,
          currentMove: { x: 0, y: 0 },
          currentScale: 1,
          isActive: true,
        },
      }).children[0];

      let img = viewImage();
      img.attrs.onerror();
      expect(image.is_valid).toBe(true);

      vi.advanceTimersByTime(PREVIEW_RETRY_DELAYS_MS[0]);
      img = viewImage();
      expect(img.attrs.srcset).toBe(
        "/p/small?preview_retry=1 960w, /p/medium?preview_retry=1 1920w, /p/large?preview_retry=1 3840w",
      );

      for (let index = 1; index < PREVIEW_RETRY_DELAYS_MS.length; index += 1) {
        img.attrs.onerror();
        vi.advanceTimersByTime(PREVIEW_RETRY_DELAYS_MS[index]);
        img = viewImage();
      }
      img.attrs.onerror();

      expect(image.is_valid).toBe(false);
      const root = document.createElement("div");
      m.render(root, ImageViewerItem.view({
        attrs: {
          image,
          currentMove: { x: 0, y: 0 },
          currentScale: 1,
          isActive: true,
        },
      }));
      expect(root.textContent).toContain("Preview is not available");
    });
  });

  describe("URL sync (?image=<uuid>)", () => {
    const IMAGE_NODE_ID = "11111111-1111-1111-1111-111111111111";
    const NEXT_NODE_ID = "22222222-2222-2222-2222-222222222222";

    beforeEach(() => {
      window.history.replaceState(null, "", "/files/notes");
      // Spy on back(): jsdom navigation is not observable, so the spy proves
      // restoreHistory pops without actually moving the URL.
      vi.spyOn(window.history, "back").mockReturnValue();
    });

    const createVnodeWithIds = (imageCount = 1) => createVnode(
      imageCount,
      0,
      (name) => ({
        ...createFsNode(name),
        id: name === "img0.png" ? IMAGE_NODE_ID : NEXT_NODE_ID,
      }),
    );

    describe("open", () => {
      it("pushes a history entry pointing at the open file", () => {
        const vnode = createVnodeWithIds();

        expect(readImageUrl()).toBe(IMAGE_NODE_ID);
        expect(vnode.state.historyPushed).toBe(true);
      });

      it("leaves a deep-linked URL untouched", () => {
        window.history.replaceState(null, "", `/files/notes?image=${IMAGE_NODE_ID}`);
        const lengthBefore = window.history.length;

        const vnode = createVnodeWithIds();

        expect(readImageUrl()).toBe(IMAGE_NODE_ID);
        expect(vnode.state.historyPushed).toBe(false);
        expect(window.history.length).toBe(lengthBefore);
      });

      it("does nothing for nodes without an id", () => {
        const vnode = createVnode();

        expect(readImageUrl()).toBeNull();
        expect(vnode.state.historyPushed).toBe(false);
      });
    });

    describe("slide", () => {
      it("points the URL at the completed slide without a history entry", () => {
        const vnode = createVnodeWithIds(2);
        const lengthBefore = window.history.length;
        vnode.state.isSliding = true;

        ImageViewerModal.completeSlide(vnode, vnode.state.images[1]);

        expect(readImageUrl()).toBe(NEXT_NODE_ID);
        expect(window.history.length).toBe(lengthBefore);
      });

      it("points the URL at the slide when animations are disabled", () => {
        vi.stubGlobal("matchMedia", () => ({ matches: true }));
        const vnode = createVnodeWithIds(2);

        expect(ImageViewerModal.slide(vnode, true)).toBe(true);

        expect(readImageUrl()).toBe(NEXT_NODE_ID);
      });
    });

    describe("popstate", () => {
      const openWithRegistry = () => {
        const vnode = createVnodeWithIds();
        const options = { modalShow: true, modalClosing: false };
        vnode.attrs.modalId = [ImageViewerModal, options];
        ImageViewerModal.oncreate(vnode);
        return { vnode, options };
      };

      it("closes the viewer when Back moves the URL away from the file", () => {
        const { vnode, options } = openWithRegistry();

        window.history.replaceState(null, "", "/files/notes");
        window.dispatchEvent(new PopStateEvent("popstate"));

        expect(options.modalClosing).toBe(true);
        expect(options.modalShow).toBe(false);

        ImageViewerModal.onremove(vnode);
      });

      it("keeps the viewer open when the URL still shows its file", () => {
        const { vnode, options } = openWithRegistry();

        window.dispatchEvent(new PopStateEvent("popstate"));

        expect(options.modalClosing).toBe(false);

        ImageViewerModal.onremove(vnode);
      });
    });

    describe("close", () => {
      it("pops the pushed entry when the viewer closes by itself", () => {
        const vnode = createVnodeWithIds();

        ImageViewerModal.onremove(vnode);

        expect(window.history.back).toHaveBeenCalledTimes(1);
        // The URL is untouched: the pop restores the folder entry, not a
        // param rewrite.
        expect(readImageUrl()).toBe(IMAGE_NODE_ID);
      });

      it("drops the param of a deep-linked entry without touching history", () => {
        window.history.replaceState(null, "", `/files/notes?image=${IMAGE_NODE_ID}`);
        const vnode = createVnodeWithIds();

        ImageViewerModal.onremove(vnode);

        expect(window.history.back).not.toHaveBeenCalled();
        expect(readImageUrl()).toBeNull();
      });

      it("does nothing when the URL was already handled by popstate", () => {
        const vnode = createVnodeWithIds();
        vnode.state.historyHandled = true;

        ImageViewerModal.onremove(vnode);

        expect(window.history.back).not.toHaveBeenCalled();
        expect(readImageUrl()).toBe(IMAGE_NODE_ID);
      });

      it("pops the pushed entry when the modal close button closes the viewer", () => {
        const root = document.createElement("div");
        document.body.appendChild(root);
        const items = [{ ...createFsNode("img0.png"), id: IMAGE_NODE_ID }];
        m.mount(root, { view: () => m(ModalsAndBackdrop) });
        showModal(ImageViewerModal, { currentImg: items[0], items });
        m.redraw.sync();

        root.querySelector(".btn-close").click();
        m.redraw.sync();
        m.redraw.sync();

        expect(window.history.back).toHaveBeenCalledTimes(1);
        expect(isModalOpen()).toBe(false);
        m.mount(root, null);
        root.remove();
      });
    });
  });
});
