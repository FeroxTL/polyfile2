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

const createVnode = (imageCount = 1, currentIndex = 0) => {
  const items = Array.from({ length: imageCount }, (_, i) => createFsNode(`img${i}.png`));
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
  });

  describe("pointerUpEvent", () => {
    it("resets horizontal move when a single image is dragged past the slide offset", () => {
      const vnode = createVnode(1);

      triggerPointerUpWithDrag(vnode, DRAG_PAST_SLIDE_OFFSET);

      expect(vnode.state.currentMove.x).toBe(0);
    });

    it("keeps horizontal move when multiple images are dragged past the slide offset", () => {
      const vnode = createVnode(2);

      triggerPointerUpWithDrag(vnode, DRAG_PAST_SLIDE_OFFSET);

      expect(vnode.state.currentMove.x).toBe(DRAG_PAST_SLIDE_OFFSET);
      expect(vnode.state.isSliding).toBe(true);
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
        pressKey("ArrowRight");
        expect(vnode.state.currentImg.fs_node.name).toBe("img1.png");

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
