import m from "mithril";
import { tinykeys } from "tinykeys";
import { Modal, closeModal } from "../ui-kit/modal";

import { checkAnimationsDisabled, reflow } from "../utils/animations";
import { clearImageUrl, pushImageUrl, readImageUrl, replaceImageUrl } from "../utils/imageViewerUrl";
import { isViewerMedia } from "../utils/mediaTypes";
import { PREVIEW_RETRY_DELAYS_MS, withPreviewAttempt } from "../utils/previewRetry";
import { loadOriginalOnZoom } from "../utils/imageViewerSettings";
import Card from "@polyfile/core/ui-kit/card";

const WHEEL_ZOOM = 0.5
const SLIDE_OFFSET = 30;
// Fallback for a missed transitionend: slide duration + 50 ms (the duration
// lives on .carousel-item in image-viewer.scss, not Bootstrap's default).
const SLIDE_FALLBACK_MS = 450;
// A gesture shorter than both limits counts as a tap (toggle playback), not a drag.
const TAP_MAX_DURATION_MS = 300;
const TAP_MAX_MOVE_PX = 10;

// Video transport: time format and progress percentage.
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_MINUTE = 60;
const PERCENT_BASE = 100;

// Scale limits
const MIN_SCALE = 1;
const MAX_SCALE = 4;

// Transition classes
const CLASS_NAME_END = 'carousel-item-end'
const CLASS_NAME_START = 'carousel-item-start'
const CLASS_NAME_NEXT = 'carousel-item-next'
const CLASS_NAME_PREV = 'carousel-item-prev'

// The overlay UI (header, video transport bar) hides after this much idle time
// and returns on any input.
const OVERLAY_IDLE_MS = 3000;

function Point(x, y) {
  this.x = x;
  this.y = y;
}

function ImageViewerImage(fs_node) {
  this.fs_node = fs_node;
  this.is_valid = isViewerMedia(fs_node);
  this.is_video = this.is_valid && String(fs_node.mime_type).toLowerCase().startsWith("video/");
  // The <video> element exists only while playing: the poster state before
  // that behaves like a plain image and leaves no player behind on swipe.
  this.is_video_playing = false;
  // A paused (or ended) player slides like an image. The flag comes from the
  // element's play/pause/ended events; is_video_playing stays true so the
  // player and its position are never rebuilt on a swipe attempt.
  this.is_video_paused = false;
  this.preview_attempt = 0;
  this.retry_timer = null;
  // Zoom-upgrade state: null | "loading" | "loaded" | "failed" (silent
  // preview fallback, never retried).
  this.original_state = null;
  // Signed share URLs expire mid-session: the viewer refetches the listing
  // once (attrs.onUrlsExpired) and bumps url_version to rebuild the <video>
  // element with a fresh src, resuming playback at resume_time.
  this.urls_refreshed = false;
  this.url_version = 0;
  this.resume_time = null;
  // State of the custom transport bar (touch devices have no native controls).
  this.video_el = null;
  this.current_time = 0;
  this.duration = 0;
  this.volume = 1;
  this.muted = false;
}

// Preview variant -> intrinsic width descriptor for the `srcset` attribute.
const PREVIEW_WIDTHS = {small: 960, medium: 1920, large: 3840};

const buildSrcSet = (fsNode, attempt = 0) => {
  const previewUrls = fsNode.preview_urls || {};
  return Object.entries(PREVIEW_WIDTHS)
    .filter(([variant]) => previewUrls[variant])
    .map(([variant, width]) => `${withPreviewAttempt(previewUrls[variant], attempt)} ${width}w`)
    .join(", ");
};

// Widest available preview width; the fallback when the picked entry is unknown.
const largestPreviewWidth = (fsNode) => {
  const previewUrls = fsNode.preview_urls || {};
  const widths = Object.keys(PREVIEW_WIDTHS)
    .filter((variant) => previewUrls[variant])
    .map((variant) => PREVIEW_WIDTHS[variant]);
  return widths.length ? Math.max(...widths) : PREVIEW_WIDTHS.large;
};

// The still-image slide. While the original is loading/loaded, srcset is
// emptied so the browser shows src; a failed fetch falls back to the preview.
const buildImageMedia = (image, isActive, currentMove, currentScale) => {
  const attempt = image.preview_attempt || 0;
  const srcset = buildSrcSet(image.fs_node, attempt);
  const showOriginal = image.original_state === "loading" || image.original_state === "loaded";
  // Empty string, never null: Mithril assigns null to reflected properties
  // when removing them, and srcset stringifies that to the literal "null" —
  // the browser fetches it as a relative URL. Empty srcset = no candidates.
  const effectiveSrcset = showOriginal ? "" : srcset;
  return m("img.d-block", {
    draggable: false,
    src: image.fs_node.download_url,
    srcset: effectiveSrcset,
    sizes: effectiveSrcset ? "100vw" : "",
    alt: image.fs_node.name,
    style: isActive && {
      transform: `translate(${currentMove.x}px, ${currentMove.y}px) scale(${currentScale})`,
    } || null,
    onload: () => {
      if (image.original_state === "loading") {
        image.original_state = "loaded";
        m.redraw();
      }
    },
    onerror: () => {
      if (image.original_state === "loading") {
        image.original_state = "failed";
        m.redraw();
        return;
      }
      if (attempt < PREVIEW_RETRY_DELAYS_MS.length && buildSrcSet(image.fs_node)) {
        if (image.retry_timer) {
          clearTimeout(image.retry_timer);
        }
        image.retry_timer = setTimeout(() => {
          image.retry_timer = null;
          image.preview_attempt = attempt + 1;
          m.redraw();
        }, PREVIEW_RETRY_DELAYS_MS[attempt]);
        return;
      }
      image.is_valid = false;
    }
  });
};

// Video slide before play: a poster frame with a play button. The <video>
// element is created only after the play click, so swiping through slides
// never spawns players or audio.
const buildVideoPoster = (image, previewUrls, isActive, currentMove, currentScale) => {
  const posterUrl = previewUrls.small || previewUrls.thumb || null;
  // The w-100 class keeps the container full width: as a flex item it would
  // otherwise shrink to the poster's width, and the absolutely positioned
  // play button would center on that instead of the slide.
  // The drag offset rides on the whole block: a video without a preview has
  // no <img> to bind it to, and the play button should move with the poster.
  return m(".position-relative.d-flex.align-items-center.justify-content-center.h-100.w-100.bg-black", {
    style: isActive && {
      transform: `translate(${currentMove.x}px, ${currentMove.y}px) scale(${currentScale})`,
    } || null,
  }, [
    posterUrl && m("img.d-block", {
      draggable: false,
      src: posterUrl,
      alt: image.fs_node.name,
      // A missing poster is decorative: keep the play button usable.
      onerror: (ev) => { ev.target.style.display = "none"; },
    }),
    m("button.btn.btn-primary.rounded-circle.position-absolute.top-50.start-50.translate-middle.p-4[type=button]", {
      class: "poster-play-btn",
      onclick: (e) => {
        e.preventDefault();
        image.is_video_playing = true;
        m.redraw();
      },
    }, m("i.fa.fa-play")),
  ]);
};

const formatVideoTime = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) {return "0:00"}
  const total = Math.floor(seconds);
  const hours = Math.floor(total / SECONDS_PER_HOUR);
  const minutes = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const secs = String(total % SECONDS_PER_MINUTE).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${secs}` : `${minutes}:${secs}`;
};

// Click or drag on the progress bar jumps the player to that fraction of duration.
const seekVideoTo = (image, ev) => {
  const {video_el: videoEl, duration} = image;
  if (!videoEl || !(duration > 0)) {return}
  const rect = ev.currentTarget.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
  videoEl.currentTime = ratio * duration;
  image.current_time = videoEl.currentTime;
};

// Every device gets the same transport bar: native controls consume touches on
// some browsers (Firefox turns them into its own play/pause and kills the
// swipe) and offer nothing we can hide or restyle.
const buildVideoControls = (image, onActivity, hidden) => {
  if (!image.is_valid || !image.is_video || !image.is_video_playing) {
    return false;
  }
  const {video_el: videoEl, is_video_paused: paused, current_time, duration, volume, muted} = image;
  const progress = duration > 0 ? Math.min(1, current_time / duration) : 0;
  return m(".video-controls.position-absolute.bottom-0.start-0.end-0", {
    // Sibling of the keyed <video>: a keyed fragment requires every child keyed.
    key: "video-controls",
    class: hidden ? "overlay-hidden" : null,
    // The carousel owns swipe/pan/tap-to-toggle; bar gestures must not reach it.
    // Bar gestures are activity too: the idle timer must not hide the bar
    // mid-interaction.
    onpointerdown: (ev) => {ev.stopPropagation(); onActivity?.()},
    onpointermove: (ev) => ev.stopPropagation(),
    onpointerup: (ev) => ev.stopPropagation(),
  }, [
    m("button.video-ctrl-btn[type=button]", {
      "aria-label": paused ? "Play" : "Pause",
      onclick: () => {
        if (!videoEl) {return}
        if (paused) {
          videoEl.play().catch(() => {
            // Playback may still be rejected (policy/codec); the bar stays.
          });
        } else {
          videoEl.pause();
        }
        // The pause/play events land asynchronously; the icon flips on this tap.
        image.is_video_paused = videoEl.paused;
        m.redraw();
      },
    }, m("i.fa", {class: paused ? "fa-play" : "fa-pause"})),
    m(".video-progress", {
      onpointerdown: (ev) => {
        ev.stopPropagation();
        onActivity?.();
        ev.currentTarget.setPointerCapture?.(ev.pointerId);
        seekVideoTo(image, ev);
      },
      onpointermove: (ev) => {
        ev.stopPropagation();
        if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
          seekVideoTo(image, ev);
        }
      },
    }, m(".video-progress-fill", {style: {width: `${progress * PERCENT_BASE}%`}})),
    m(".video-time", `${formatVideoTime(current_time)} / ${formatVideoTime(duration)}`),
    m("button.video-ctrl-btn[type=button]", {
      "aria-label": muted ? "Unmute" : "Mute",
      onclick: () => {
        if (!videoEl) {return}
        image.muted = !muted;
        videoEl.muted = image.muted;
        m.redraw();
      },
    }, m("i.fa", {class: muted || volume === 0 ? "fa-volume-off" : "fa-volume-up"})),
    m("input.form-range.video-volume[type=range]", {
      min: 0,
      max: 1,
      step: 0.05,
      value: volume,
      "aria-label": "Volume",
      oninput: (ev) => {
        image.volume = Number(ev.target.value);
        if (videoEl) {
          videoEl.volume = image.volume;
          if (image.volume > 0) {
            image.muted = false;
          }
        }
        m.redraw();
      },
    }),
    m("button.video-ctrl-btn[type=button]", {
      "aria-label": "Fullscreen",
      onclick: () => {
        if (!videoEl) {return}
        // Fullscreen the whole slide, not the <video> element: the transport
        // bar is a sibling of the element and would disappear with it.
        const slideEl = videoEl.closest?.(".carousel-item") || videoEl.parentElement;
        if (document.fullscreenElement) {
          document.exitFullscreen();
        } else {
          slideEl?.requestFullscreen?.();
        }
      },
    }, m("i.fa", {class: "fa-expand"})),
  ]);
};

// Fallback card for nodes without a viewable preview.
const buildDownloadCard = (image, isActive, currentMove) => m(".col-md-5 p-lg-5 m-auto",
  m(Card, {
    title: image.fs_node.name,
    style: isActive && {
      left: `${currentMove.x}px`,
    } || null,
  }, [
    m("h4", "Preview is not available"),
    m("p", "You can download this file"),
    m("a.btn btn-primary me-md-2", {
      class: image.fs_node.download_url ? "" : "disabled",
      href: m.buildPathname(image.fs_node.download_url || "#", {
        disposition: "attachment",
      }),
    }, "Download"),
  ]));

export const ImageViewerItem = {
  onremove(vnode) {
    const { image } = vnode.attrs;
    if (image.retry_timer) {
      clearTimeout(image.retry_timer);
      image.retry_timer = null;
    }
  },

  view(vnode) {
    const {image, currentMove, currentScale, isActive, onActivity, overlayHidden} = vnode.attrs;
    const previewUrls = image.fs_node.preview_urls || {};

    let media = null;
    if (image.is_valid && image.is_video && image.is_video_playing) {
      media = m("video.d-block.w-100", {
        // A fresh URL bumps the version, which rebuilds the element with the
        // new src instead of leaving the errored one in place.
        key: image.url_version,
        // No native controls anywhere: the custom transport bar is the single
        // player UI (see buildVideoControls).
        autoplay: true,
        src: image.fs_node.download_url,
        // Empty, not null: Mithril stringifies null on reflected properties.
        poster: previewUrls.small || previewUrls.thumb || "",
        // Follows the swipe drag while paused; identity (move 0, scale 1)
        // during playback, where panning is disabled.
        style: isActive && {
          transform: `translate(${currentMove.x}px, ${currentMove.y}px) scale(${currentScale})`,
        } || null,
        onplay: () => {image.is_video_paused = false; m.redraw()},
        onpause: () => {image.is_video_paused = true; m.redraw()},
        // Playback end pauses the element without a pause event.
        onended: () => {image.is_video_paused = true; m.redraw()},
        onloadedmetadata: (ev) => {
          image.duration = ev.target.duration;
          m.redraw();
        },
        ontimeupdate: (ev) => {
          image.current_time = ev.target.currentTime;
          m.redraw();
        },
        oncreate: (v) => {
          // The transport bar drives this element directly.
          image.video_el = v.dom;
          image.volume = v.dom.volume;
          image.muted = v.dom.muted;
          // Mobile browsers block audible autoplay: the element sits paused
          // with no play event, so the swipe flag must start from the real
          // state instead of waiting for events that may never come.
          image.is_video_paused = v.dom.paused;
          // Resumed after a URL refresh: continue where playback stopped.
          if (image.resume_time) {
            v.dom.currentTime = image.resume_time;
            image.resume_time = null;
            v.dom.play().catch(() => {
              // Autoplay may be blocked; the controls stay available.
            });
          }
        },
        onerror: (ev) => {
          // Signed share URLs expire mid-session: refetch the listing once
          // and resume at the same position instead of dropping to the card.
          if (!image.urls_refreshed && vnode.attrs.onUrlsExpired) {
            image.urls_refreshed = true;
            const resumeTime = ev?.target?.currentTime || 0;
            vnode.attrs.onUrlsExpired().then((nodes) => {
              const fresh = (nodes || []).find((node) => node.id === image.fs_node.id);
              if (!fresh) {
                image.is_valid = false;
                m.redraw();
                return;
              }
              Object.assign(image.fs_node, fresh);
              image.resume_time = resumeTime;
              image.url_version = (image.url_version || 0) + 1;
              m.redraw();
            }).catch(() => {
              image.is_valid = false;
              m.redraw();
            });
            return;
          }
          // Codecs are not always supported by the browser: fall back
          // to the download card, no preview retries here.
          image.is_valid = false;
          m.redraw();
        },
      });
    } else if (image.is_valid && image.is_video) {
      media = buildVideoPoster(image, previewUrls, isActive, currentMove, currentScale);
    } else if (image.is_valid) {
      media = buildImageMedia(image, isActive, currentMove, currentScale);
    }

    const slideChildren = [media || buildDownloadCard(image, isActive, currentMove)];
    const controls = buildVideoControls(image, onActivity, overlayHidden);
    if (controls) {
      slideChildren.push(controls);
    }
    return m(".d-flex h-100.position-relative", slideChildren);
  }
};

/*
* Return the previous/next element of a list.
*/
// The carousel keeps media only for the current slide and its immediate
// neighbors (wrapping): three previews at a time, never an empty frame.
const isWithinSlideWindow = (currentIndex, imagesLength, index) => {
  const distance = (index - currentIndex + imagesLength) % imagesLength;
  return distance <= 1 || distance >= imagesLength - 1;
};

const getNextElementIndex = (itemsLength, currentIndex, isNext) => {
  let nextIndex = (currentIndex + (isNext ? 1 : -1)) % itemsLength;
  if (nextIndex < 0) {nextIndex = itemsLength - 1}
  return nextIndex;
}

/*
* Buttons to go to previous/next element.
* */
const ImageViewerButton = {
  view(vnode) {
    return (
      m("button.d-none d-sm-flex z-0 bg-black[type=button]", {
        class: vnode.attrs.class,
        onclick: (e) => {
          e.preventDefault();
          vnode.attrs.slide();
        },
      }, vnode.children)
    )
  }
};

/*
* Check if element is inside bounding box.
* */
const checkImgFits = (imgSize, parentSize, currentMove) => {
  // There is no need to shift the image if it fits within the parent element
  if (imgSize > parentSize) {
    // Check one side
    const move = Math.min((imgSize - parentSize) / 2, currentMove);
    // Check another side
    return Math.max((parentSize - imgSize) / 2, move);
  }
  return 0;
}

/*
* Modal for image viewer.
* */
const ImageViewerModal = {
  // Disable backdrop because modal is fullscreen
  backdrop: false,

  oninit(vnode) {
    if (!vnode.attrs.currentImg) {
      throw new Error("Argument 'currentImg' is required")
    }
    const items = vnode.attrs.items || [vnode.attrs.currentImg];

    vnode.state.images = items.map((item) => new ImageViewerImage(item));
    vnode.state.currentImg = vnode.state.images.find(item => item.fs_node === vnode.attrs.currentImg);
    vnode.state.itemsEl = [];

    // URL sync: `?image=<uuid>` records the open file so browser Back closes
    // the viewer and a copied link reopens it. A deep-linked URL already names
    // the file and owns no history entry to pop on close.
    vnode.state.historyPushed = false;
    vnode.state.historyHandled = false;
    if (vnode.attrs.currentImg.id && readImageUrl() !== vnode.attrs.currentImg.id) {
      pushImageUrl(vnode.attrs.currentImg.id);
      vnode.state.historyPushed = true;
    }
    // Per-device preference, read once per open: settings is a separate route.
    vnode.state.loadOriginalOnZoom = loadOriginalOnZoom();

    // Image transform
    vnode.state.currentScale = MIN_SCALE;
    vnode.state.currentMove = new Point(0, 0);
    vnode.state.prevMove = new Point(0, 0);
    vnode.state.initialEvPos = new Point(0, 0);

    // Pinch detection: one entry per active pointer (id + latest coords).
    vnode.state.evCache = [];
    vnode.state.prevDiff = -1;
    vnode.state.wasZoomed = false;
    vnode.state.isSliding = false;
    vnode.state.slideTimer = null;
    vnode.state.slideDrainTimer = null;
    vnode.state.dragInterrupted = false;
    vnode.state.pendingSlide = null;

    // Tap detection toggles video playback (there are no native controls).
    vnode.state.tapTime = 0;
    vnode.state.tapX = 0;
    vnode.state.tapY = 0;

    // Viewer UI autohide: the header and the transport bar fade out after idle.
    vnode.state.overlayIdle = false;
    vnode.state.overlayTimer = null;
  },

  oncreate(vnode) {
    // Arrow keys flip images like the on-screen prev/next buttons.
    vnode.state.unsubscribeShortcuts = tinykeys(window, {
      "ArrowLeft": (event) => this.arrowSlide(vnode, false, event),
      "ArrowRight": (event) => this.arrowSlide(vnode, true, event),
    });
    this.restartOverlayTimer(vnode);
    if (vnode.attrs.currentImg.id) {
      vnode.state.onPopstate = () => this.handlePopstate(vnode);
      window.addEventListener("popstate", vnode.state.onPopstate);
    }
  },

  onremove(vnode) {
    clearTimeout(vnode.state.slideTimer);
    clearTimeout(vnode.state.slideDrainTimer);
    clearTimeout(vnode.state.overlayTimer);
    if (vnode.state.unsubscribeShortcuts) {
      vnode.state.unsubscribeShortcuts();
    }
    if (vnode.state.onPopstate) {
      window.removeEventListener("popstate", vnode.state.onPopstate);
      vnode.state.onPopstate = null;
    }
    this.restoreHistory(vnode);
  },

  // The URL moved on its own (browser Back/Forward): it is the source of truth
  // now, so closing must not rewrite history — only drop the viewer if the URL
  // no longer shows its file.
  handlePopstate(vnode) {
    vnode.state.historyHandled = true;
    if (readImageUrl() !== vnode.state.currentImg.fs_node.id) {
      closeModal(vnode.attrs.modalId);
    }
  },

  // Undo the viewer's own history entry on close: pop the pushed entry (the
  // browser is already at the folder), or drop the param of a deep-linked
  // entry that belongs to the folder.
  restoreHistory(vnode) {
    const nodeId = vnode.attrs.currentImg.id;
    if (vnode.state.historyHandled || !nodeId) {
      return;
    }
    if (vnode.state.historyPushed) {
      window.history.back();
    } else if (readImageUrl() === nodeId) {
      clearImageUrl();
    }
  },

  // Any input (pointer, wheel, keys, slide buttons) wakes the overlay and
  // restarts the idle timer; the timer itself only ever hides it.
  wakeOverlay(vnode) {
    vnode.state.overlayIdle = false;
    this.restartOverlayTimer(vnode);
  },

  restartOverlayTimer(vnode) {
    clearTimeout(vnode.state.overlayTimer);
    vnode.state.overlayTimer = setTimeout(() => {
      vnode.state.overlayTimer = null;
      vnode.state.overlayIdle = true;
      m.redraw();
    }, OVERLAY_IDLE_MS);
  },

  // Queue a slide while one is in flight instead of dropping it: a single
  // slot keeps only the latest direction, so held keys can't backlog.
  requestSlide(vnode, isNext) {
    this.wakeOverlay(vnode);
    if (vnode.state.isSliding) {
      vnode.state.pendingSlide = isNext;
      return false;
    }
    return this.slide(vnode, isNext);
  },

  // Keyboard slide: queued while a slide is already in flight, like the buttons.
  arrowSlide(vnode, isNext, event) {
    event.preventDefault();
    if (this.requestSlide(vnode, isNext)) {
      m.redraw();
    }
  },

  // Get current image element. Can return non-img element if image not valid.
  getCurrentImgEl(vnode) {
    const currentIndex = vnode.state.images.indexOf(vnode.state.currentImg);
    const el = vnode.state.itemsEl[currentIndex];
    return el.querySelector('img') || el.firstChild;
  },

  // Check if image element fits inside bounding box.
  checkImgElFits(vnode, allowXOverflow=false) {
    const {currentMove, currentScale} = vnode.state;
    const currentImgEl = this.getCurrentImgEl(vnode);
    const parentElementEl = currentImgEl.parentElement;

    if (!allowXOverflow) {
      currentMove.x = checkImgFits(currentImgEl.offsetWidth * currentScale, parentElementEl.offsetWidth, currentMove.x);
    }
    currentMove.y = checkImgFits(currentImgEl.offsetHeight * currentScale, parentElementEl.offsetHeight, currentMove.y);
  },

  // Slide to previous/next image. Returns true when a slide actually starts.
  slide(vnode, isNext) {
    const {currentMove, images, itemsEl} = vnode.state;
    const currentIndex = images.indexOf(vnode.state.currentImg);
    const nextIndex = getNextElementIndex(images.length, currentIndex, isNext);

    if (currentIndex === nextIndex) {
      return false;
    }

    // Any slide invalidates an in-flight drag: its baseline must not survive
    // the slide (re-anchored in pointerMoveEvent).
    vnode.state.dragInterrupted = true;

    // Leaving a video slide drops its playing flag: the <video> element is
    // removed on the next redraw, so no player or audio survives the swipe.
    images[currentIndex].is_video_playing = false;
    images[currentIndex].is_video_paused = false;

    currentMove.y = 0;
    vnode.state.currentScale = 1;

    if (checkAnimationsDisabled()) {
      // No transitionend will fire: reset the drag offset and zoom flag here.
      currentMove.x = 0;
      vnode.state.wasZoomed = false;
      vnode.state.currentImg = images[nextIndex];
      this.syncSlideUrl(vnode);
      return true;
    }

    // Animated path: the drag offset deliberately rides along the carousel
    // slide (native flick feel) and is cleared by completeSlide. Resetting it
    // here would snap the image back to center against the slide — a jerk.

    // Carousel elements (not images)
    const activeElement = itemsEl[currentIndex];
    const nextElement = itemsEl[nextIndex];
    const directionalClassName = isNext ? CLASS_NAME_START : CLASS_NAME_END
    const orderClassName = isNext ? CLASS_NAME_NEXT : CLASS_NAME_PREV

    vnode.state.isSliding = true;
    // The image this slide animates toward. transitionend also fires on the
    // outgoing item; with a queued slide (isSliding true again) that late
    // event must not complete the new slide.
    vnode.state.slideTarget = images[nextIndex];
    nextElement.classList.add(orderClassName)
    reflow(nextElement)
    activeElement.classList.add(directionalClassName)
    nextElement.classList.add(directionalClassName)
    // Bootstrap also guards with a timer; a missed transitionend would
    // otherwise lock navigation until the modal is reopened.
    vnode.state.slideTimer = setTimeout(
      () => this.completeSlide(vnode, images[nextIndex]),
      SLIDE_FALLBACK_MS,
    );
    return true;
  },

  // Zoom around a viewport point (the cursor for the wheel, the midpoint of
  // two fingers for a pinch): the image point under the focal point stays
  // there while the scale changes. Scaling runs around the element's centre,
  // so shifting the pan by (1 - k) * (focal - centre) pins that point, where
  // k is the new-to-old scale ratio.
  setCurrentScale(vnode, newScale, focalX, focalY) {
    const {currentMove} = vnode.state;
    const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, newScale));

    // Zooming out to full size drops the pan position.
    if (nextScale === MIN_SCALE) {
      currentMove.x = 0;
      currentMove.y = 0;
      vnode.state.currentScale = MIN_SCALE;
      vnode.state.wasZoomed = false;
      return;
    }

    const rect = this.getCurrentImgEl(vnode).getBoundingClientRect();
    const factor = nextScale / vnode.state.currentScale;
    currentMove.x += (1 - factor) * (focalX - (rect.left + rect.width / 2));
    currentMove.y += (1 - factor) * (focalY - (rect.top + rect.height / 2));
    vnode.state.currentScale = nextScale;
    // A zoomed image must not slide away on a horizontal swipe.
    vnode.state.wasZoomed = true;
    this.checkImgElFits(vnode);
    this.upgradeToOriginalOnZoom(vnode);
  },

  // Zooming past the displayed preview would only upscale: fetch the original,
  // when the per-device preference allows. One-shot per image; a failed fetch
  // falls back silently; zooming back out never cancels it.
  upgradeToOriginalOnZoom(vnode) {
    const image = vnode.state.currentImg;
    if (!vnode.state.loadOriginalOnZoom || !image.is_valid || image.is_video || image.original_state !== null) {
      return;
    }
    const imgEl = this.getCurrentImgEl(vnode);
    // Device pixels (layout * scale * dpr) vs the srcset entry actually picked.
    const variant = (imgEl.currentSrc || "").match(/preview\/(?<variant>\w+)\//u)?.groups?.variant;
    const displayedWidth = (variant && PREVIEW_WIDTHS[variant]) || largestPreviewWidth(image.fs_node);
    if (imgEl.offsetWidth * vnode.state.currentScale * window.devicePixelRatio > displayedWidth) {
      image.original_state = "loading";
      m.redraw();
    }
  },

  // Settle the slide after a pointer is released: snap back or start a slide.
  settleImage(vnode) {
    const {currentScale, currentMove} = vnode.state;
    const currentImgEl = this.getCurrentImgEl(vnode);
    if (!currentImgEl) {return}
    const parentElementEl = currentImgEl.parentElement;
    const currentWidth = currentImgEl.offsetWidth * currentScale;

    // Judge the pan by horizontal overflow, not by height: a landscape image in
    // a portrait box fits vertically while overflowing horizontally, and such a
    // pan must survive the release.
    if (currentWidth > parentElementEl.offsetWidth) {
      return;
    }
    if (Math.abs(currentMove.x) > SLIDE_OFFSET && !vnode.state.wasZoomed) {
      const hasSlid = this.slide(vnode, currentMove.x < 0);
      if (!hasSlid) {
        currentMove.x = 0;
      }
    } else {
      currentMove.x = 0;
    }
  },

  pointerUpEvent(vnode, ev) {
    const {evCache, initialEvPos} = vnode.state;
    // Remove this event from the target's cache; a stray pointerup for an
    // unknown id must not evict another pointer's entry
    const index = evCache.findIndex(
      (cachedEv) => cachedEv.pointerId === ev.pointerId,
    );
    if (index !== -1) {
      evCache.splice(index, 1);
    }

    // A pinch that ends with one finger still down: its drag baseline
    // predates the pinch, so the next move would replay a stale delta and
    // jump the image. Re-anchor it on the next move, like a slide interrupt.
    if (evCache.length === 1) {
      vnode.state.dragInterrupted = true;
    }

    if (evCache.length === 0 && !vnode.state.isSliding) {
      this.toggleVideoOnTap(vnode, ev);

      // A playing (not paused) video has no pan/zoom, so there is nothing to
      // snap back or slide from. A paused video settles like an image.
      const {is_video, is_video_playing, is_video_paused} = vnode.state.currentImg;
      if (is_video && is_video_playing && !is_video_paused) {
        vnode.state.wasZoomed = false;
      } else {
        this.settleImage(vnode);
      }
    } else if (evCache.length === 0 && index !== -1) {
      // A swipe that finished mid-slide queues its intent: during a slide the
      // pan offset is the frozen riding offset, so judge by pointer travel.
      // The trailing pointerleave of a touch (fired right after pointerup)
      // and any stray event for an already released id must not queue a
      // second slide for the same gesture.
      const deltaX = ev.clientX - initialEvPos.x;
      if (Math.abs(deltaX) > SLIDE_OFFSET) {
        this.requestSlide(vnode, deltaX < 0);
      }
    }

    // If the number of pointers down is less than two then reset diff tracker
    if (evCache.length < 2) {
      vnode.state.prevDiff = -1;
    }
  },

  // A short, near-stationary touch on a video slide toggles playback: the
  // player has no native controls anywhere (they consume touches on some
  // browsers and break the swipe), so the tap is the only quick toggle.
  // Only pointerup counts: the trailing pointerleave of a touch must not
  // toggle a second time.
  toggleVideoOnTap(vnode, ev) {
    if (ev.type !== "pointerup") {return}
    const {tapTime, tapX, tapY} = vnode.state;
    if (ev.timeStamp - tapTime > TAP_MAX_DURATION_MS ||
        Math.abs(ev.clientX - tapX) > TAP_MAX_MOVE_PX ||
        Math.abs(ev.clientY - tapY) > TAP_MAX_MOVE_PX) {return}

    const image = vnode.state.currentImg;
    const videoEl = this.getCurrentImgEl(vnode).querySelector("video");
    if (!videoEl) {return}
    if (videoEl.paused) {
      videoEl.play().catch(() => {
        // Playback may still be rejected (policy/codec); the poster stays.
      });
    } else {
      videoEl.pause();
    }
    // The pause/play events land asynchronously; the transport bar icon has
    // to flip on this tap.
    image.is_video_paused = videoEl.paused;
    m.redraw();
  },

  wheelEvent(vnode, ev) {
    // Mouse wheel event
    ev.preventDefault();
    this.wakeOverlay(vnode);
    const {currentScale, currentImg} = vnode.state;
    // Videos are never zoomed: the poster is a still frame that the player
    // replaces 1:1 on play, so zooming it would only snap back.
    if (!currentImg.is_valid || currentImg.is_video) {return}

    if (!vnode.state.isSliding) {
      this.setCurrentScale(
        vnode,
        ev.deltaY > 0 ? currentScale - WHEEL_ZOOM : currentScale + WHEEL_ZOOM,
        ev.clientX,
        ev.clientY,
      )
    }
  },

  pointerDownEvent(vnode, ev) {
    this.wakeOverlay(vnode);
    const {evCache, prevMove, initialEvPos, currentMove} = vnode.state;
    // A drag that starts outside a slide never inherits a stale baseline; a
    // finger already down during the slide keeps its flag for re-anchoring.
    if (!vnode.state.isSliding) {
      vnode.state.dragInterrupted = false;
    }
    evCache.push({pointerId: ev.pointerId, clientX: ev.clientX, clientY: ev.clientY});
    if (evCache.length === 1) {
      vnode.state.tapTime = ev.timeStamp;
      vnode.state.tapX = ev.clientX;
      vnode.state.tapY = ev.clientY;
    }
    initialEvPos.x = ev.clientX;
    initialEvPos.y = ev.clientY;
    prevMove.x = currentMove.x;
    prevMove.y = currentMove.y;
  },

  pointerMoveEvent(vnode, ev) {
    this.wakeOverlay(vnode);
    const {evCache, currentScale, prevDiff, prevMove, initialEvPos, currentMove, currentImg} = vnode.state;

    // If one pointer is down - move image (a playing video excepted: only a
    // paused one pans, so a swipe never fights the player controls)
    if (evCache.length === 1 && !vnode.state.isSliding &&
        !(currentImg.is_video && currentImg.is_video_playing && !currentImg.is_video_paused)) {
      if (vnode.state.dragInterrupted) {
        // A slide started while this finger was down: re-anchor the drag to
        // the current position instead of replaying the stale baseline.
        vnode.state.dragInterrupted = false;
        prevMove.x = currentMove.x;
        prevMove.y = currentMove.y;
        initialEvPos.x = ev.clientX;
        initialEvPos.y = ev.clientY;
      }
      const currentImgEl = this.getCurrentImgEl(vnode);
      const parentElementEl = currentImgEl.parentElement;

      const currentHeight = currentImgEl.offsetHeight * currentScale;
      const parentHeight = parentElementEl.offsetHeight;
      const currentWidth = currentImgEl.offsetWidth * currentScale;
      const parentWidth = parentElementEl.offsetWidth;

      currentMove.y = prevMove.y + (ev.clientY - initialEvPos.y);
      currentMove.x = prevMove.x + (ev.clientX - initialEvPos.x);
      // The x pan rides free only while the image fits the box on both axes
      // (the swipe gesture); a pan of an overflowing axis stays inside the
      // visible area.
      this.checkImgElFits(
        vnode,
        currentHeight <= parentHeight && currentWidth <= parentWidth,
      );
    }

    // Refresh this pointer's cached coordinates for the pinch calculation.
    const cachedEntry = evCache.find(
      (entry) => entry.pointerId === ev.pointerId,
    );
    if (cachedEntry) {
      cachedEntry.clientX = ev.clientX;
      cachedEntry.clientY = ev.clientY;
    }

    // Multitouch handling
    if (evCache.length === 2 && !vnode.state.isSliding) {
      // Ignore invalid images and videos (no pinch zoom)
      if (!currentImg.is_valid || currentImg.is_video) {return}

      // If two pointers are down, check for pinch gestures
      // Calculate the distance between the two pointers
      const curDiff = Math.hypot(
        evCache[0].clientX - evCache[1].clientX,
        evCache[0].clientY - evCache[1].clientY,
      );

      if (prevDiff > 0) {
        const scaleFactor = curDiff / prevDiff;
        // Zoom around the midpoint of the two fingers, not the image centre.
        this.setCurrentScale(
          vnode,
          currentScale * scaleFactor,
          (evCache[0].clientX + evCache[1].clientX) / 2,
          (evCache[0].clientY + evCache[1].clientY) / 2,
        )
      }

      // Cache the distance for the next move event
      vnode.state.prevDiff = curDiff;
    }
  },

  imgTransitionEnd(vnode, image, ev) {
    // If transform (sliding) is complete we should check if image has changed
    if (
      vnode.state.isSliding
      && vnode.state.slideTarget === image
      && ev.propertyName === "transform"
      && ev.target.classList.contains("carousel-item")
    ) {
      this.completeSlide(vnode, image);
    }
  },

  // Keep `?image=<uuid>` on the visible slide. Replace, not push: a slide is
  // not a history step, Back must still land on the folder.
  syncSlideUrl(vnode) {
    const nodeId = vnode.state.currentImg.fs_node.id;
    if (nodeId) {
      replaceImageUrl(nodeId);
    }
  },

  // Adopt the slide target and reset pan/zoom state. Idempotent: the fallback
  // timer from slide() may fire after the real transitionend.
  completeSlide(vnode, image) {
    if (!vnode.state.isSliding || vnode.state.currentImg === image) {
      return;
    }
    clearTimeout(vnode.state.slideTimer);
    vnode.state.currentImg = image;
    vnode.state.isSliding = false;
    vnode.state.currentMove.x = 0;
    vnode.state.currentMove.y = 0;
    vnode.state.currentScale = MIN_SCALE;
    vnode.state.wasZoomed = false;
    this.syncSlideUrl(vnode);

    // A queued slide starts as soon as this one completes: no dead time
    // between animations. The drain waits for the next task so the finished
    // slide's late transitionend events (the outgoing item fires one too)
    // are flushed while isSliding is still false: a late event must not
    // complete the fresh slide, whose target can be that same image (a
    // two-image carousel). The redraw sync keeps the finished slide's
    // transition classes out of the next slide's way.
    if (vnode.state.pendingSlide !== null) {
      const isNext = vnode.state.pendingSlide;
      vnode.state.pendingSlide = null;
      vnode.state.slideDrainTimer = setTimeout(() => {
        vnode.state.slideDrainTimer = null;
        m.redraw.sync();
        this.requestSlide(vnode, isNext);
      }, 0);
    }
  },

  view(vnode) {
    const {images, currentImg} = vnode.state;
    const currentIndex = images.indexOf(currentImg);
    return (
      m(Modal, {fade: false, ...vnode.attrs},
        m(".image-viewer-modal modal-dialog modal-fullscreen",
          m(".modal-content", [
            m(".modal-header position-absolute top-0 start-0 w-100 z-1 bg-white bg-opacity-75", {
              // Hidden while zoomed (the pan covers it anyway) or idle.
              class: vnode.state.currentScale > 1 || vnode.state.overlayIdle ? "overlay-hidden" : null,
            }, [
              m("span.modal-title", vnode.state.isSliding && m.trust("&nbsp;") || vnode.state.currentImg.fs_node.name),
              m(Modal.modalCloseButton, vnode.attrs),
            ]),
            m(".modal-body",
              m(".carousel slide w-100", {
                  // Mouse event handling
                  onwheel: this.wheelEvent.bind(this, vnode),
                  // Multipoint touch zoom / swipe
                  onpointerdown: this.pointerDownEvent.bind(this, vnode),
                  onpointerup: this.pointerUpEvent.bind(this, vnode),
                  onpointercancel: this.pointerUpEvent.bind(this, vnode),
                  onpointerleave: this.pointerUpEvent.bind(this, vnode),
                  onpointermove: this.pointerMoveEvent.bind(this, vnode),
                }, [
                  m(".carousel-inner", images.map(
                    (image, index) => m(".carousel-item", {
                      class: currentImg === image ? "active" : "",
                      oncreate(v) {
                        vnode.state.itemsEl[index] = v.dom;
                      },
                      ontransitionend: this.imgTransitionEnd.bind(this, vnode, image),
                    }, isWithinSlideWindow(currentIndex, images.length, index)
                      ? m(ImageViewerItem, {
                          image,
                          isActive: currentImg === image,
                          currentMove: vnode.state.currentMove,
                          currentScale: vnode.state.currentScale,
                          onUrlsExpired: vnode.attrs.onUrlsExpired,
                          onActivity: () => this.wakeOverlay(vnode),
                          overlayHidden: vnode.state.overlayIdle,
                        })
                      : null)
                  )),
                  m(ImageViewerButton, {slide: () => this.requestSlide(vnode, false),
                    class: "carousel-control-prev"}, [
                    m("span.carousel-control-prev-icon[aria-hidden=true]"),
                    m("span.visually-hidden", "Previous"),
                  ]),
                  m(ImageViewerButton, {slide: () => this.requestSlide(vnode, true),
                    class: "carousel-control-next"}, [
                    m("span.carousel-control-next-icon[aria-hidden=true]"),
                    m("span.visually-hidden", "Next"),
                  ]),
                ]
              )
            ),
            // Indeterminate "original is loading" bar along the bottom edge.
            vnode.state.currentImg.original_state === "loading" &&
              m(".image-viewer-loading-bar[role=progressbar][aria-label=Loading original image]"),
          ])
        )
      )
    )
  }
}

export { ImageViewerModal };
