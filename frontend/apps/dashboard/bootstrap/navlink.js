import m from "mithril";

// `internal` marks a link whose target is an app route, so a click is handed to
// the Mithril router instead of navigating the whole document. Anything else —
// the Django admin (`/admin/`) or an absolute URL — stays a plain `<a href>`.
// Passing this explicitly beats inferring it from an allow-list of paths, which
// silently went stale and turned new routes such as `/settings/appearance` into
// full page reloads. The default is the safe one: without `internal` we never
// hijack navigation that the router cannot resolve.
const NavLink = {
  view(vnode) {
    const { attrs, children } = vnode;
    const classes = ["nav-link"]
    if (attrs.class) {
      classes.push(attrs.class);
    }

    return m(attrs.internal ? m.route.Link : "a", {
      href: attrs.href || "#",
      class: classes.join(" "),
    }, children);
  }
};

export { NavLink };
