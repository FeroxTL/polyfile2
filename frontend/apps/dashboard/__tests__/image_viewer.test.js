// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import m from "mithril";

import { ImageViewerItem, ImageViewerModal } from "@polyfile/core/components/ImageViewerModal";
import { PREVIEW_RETRY_DELAYS_MS } from "@polyfile/core/utils/previewRetry";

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

      // SLIDE_FALLBACK_MS (650) covers the 0.6 s transition plus padding.
      vi.advanceTimersByTime(700);

      expect(vnode.state.isSliding).toBe(false);
      expect(vnode.state.currentImg.fs_node.name).toBe("img1.png");
      // The offset rode along the slide and must not survive it.
      expect(vnode.state.currentMove.x).toBe(0);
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

    const renderSlide = (image) => ImageViewerItem.view({
      attrs: {
        image,
        currentMove: {x: 0, y: 0},
        currentScale: 1,
        isActive: true,
      },
    });

    const renderVideoSlide = (image) => renderSlide(image).children[0];
    // The transport bar is pushed as the second slide child on touch devices
    // only; absent (undefined) on fine pointers.
    const renderVideoControls = (image) => renderSlide(image).children[1];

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
      expect(video.attrs.controls).toBe(true);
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

    it("omits the native video controls on coarse pointers", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      const image = {...createVideoImage(), is_video_playing: true};

      expect(renderVideoSlide(image).attrs.controls).toBe(false);
    });

    it("pauses a playing video on tap when the native controls are absent", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode);

      expect(video.pause).toHaveBeenCalledTimes(1);
      expect(video.play).not.toHaveBeenCalled();
    });

    it("resumes a paused video on tap when the native controls are absent", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      const vnode = createPlayingVideoVnode(true);
      const video = mountVideoEl(vnode, true);

      tapVideo(vnode);

      expect(video.play).toHaveBeenCalledTimes(1);
      expect(video.pause).not.toHaveBeenCalled();
    });

    it("does not toggle playback for a drag instead of a tap", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode, {dx: DRAG_PAST_SLIDE_OFFSET});

      expect(video.pause).not.toHaveBeenCalled();
      expect(video.play).not.toHaveBeenCalled();
    });

    it("does not toggle on a slow press", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode, {dt: 1000});

      expect(video.pause).not.toHaveBeenCalled();
      expect(video.play).not.toHaveBeenCalled();
    });

    it("leaves playback to the native controls on fine pointers", () => {
      // Default matchMedia stub: (pointer: coarse) does not match.
      const vnode = createPlayingVideoVnode(false);
      const video = mountVideoEl(vnode, false);

      tapVideo(vnode);

      expect(video.pause).not.toHaveBeenCalled();
      expect(video.play).not.toHaveBeenCalled();
    });

    it("toggles only once when the touch ends with pointerup plus pointerleave", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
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

    it("renders the transport bar on coarse pointers while playing", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      const image = {...createVideoImage(), is_video_playing: true};

      expect(renderVideoControls(image).attrs.className).toContain("video-controls");
    });

    it("leaves the transport bar away on fine pointers", () => {
      const image = {...createVideoImage(), is_video_playing: true};

      expect(renderVideoControls(image)).toBeUndefined();
    });

    it("keeps transport bar gestures away from the carousel", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      const image = {...createVideoImage(), is_video_playing: true};
      const controls = renderVideoControls(image);
      const stopPropagation = vi.fn();

      controls.attrs.onpointerdown({stopPropagation});
      controls.attrs.onpointermove({stopPropagation});
      controls.attrs.onpointerup({stopPropagation});

      expect(stopPropagation).toHaveBeenCalledTimes(3);
    });

    it("pauses playback from the transport bar button", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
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
      vi.stubGlobal("matchMedia", () => ({matches: true}));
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
      vi.stubGlobal("matchMedia", () => ({matches: true}));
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
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const videoEl = {volume: 1, muted: false};
      const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl};
      const slider = findVnode(renderVideoControls(image), byClass("video-volume"));

      slider.attrs.oninput({target: {value: "0.4"}});

      expect(videoEl.volume).toBe(0.4);
      expect(image.volume).toBe(0.4);
    });

    it("mutes the player from the mute button", () => {
      vi.stubGlobal("matchMedia", () => ({matches: true}));
      vi.spyOn(m, "redraw").mockImplementation(() => null);
      const videoEl = {muted: false, volume: 0.8};
      const image = {...createVideoImage(), is_video_playing: true, video_el: videoEl, volume: 0.8};
      const button = findVnode(renderVideoControls(image),
        (vnode) => byClass("video-ctrl-btn")(vnode) && vnode.attrs["aria-label"] === "Mute");

      button.attrs.onclick();

      expect(videoEl.muted).toBe(true);
      expect(image.muted).toBe(true);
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

    it("omits srcset when the node has no previews", () => {
      const img = renderImage({
        name: "img.png",
        mime_type: "image/png",
        download_url: "/download/img.png",
        preview_urls: {},
      });

      expect(img.attrs.src).toBe("/download/img.png");
      expect(img.attrs.srcset).toBeNull();
      expect(img.attrs.sizes).toBeNull();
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
});
