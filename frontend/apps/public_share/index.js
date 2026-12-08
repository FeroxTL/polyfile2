import m from "mithril";
import {SHARE_URL} from "./constants/endpoints";
import {loadData, ShareDetailView} from "./ShareDetailView";

// This behavior is supported by backend
m.route.prefix = "";

// Same as the dashboard: mount into a dedicated container so untracked
// whitespace text nodes from the server template can not break Mithril's
// sibling-walk removal on route changes.
const mountRoot = document.createElement("div");
document.body.appendChild(mountRoot);

m.route(mountRoot, "/error", {
  "/error": {
    // TODO
    view() {
      return m("div", "That's an error")
    }
  },
  [SHARE_URL]: {
    onmatch: (args) => {
      loadData(args);
      return ShareDetailView;
    }
  },
})
