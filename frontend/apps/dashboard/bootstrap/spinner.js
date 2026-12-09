import m from "mithril";

export const Spinner = {
  view(vnode) {
    return (
      m(".spinner-border[role=status]", {
        class: vnode.attrs.class,
        // Inline size only when given; without it the default Bootstrap size applies.
        style: vnode.attrs.size ? { height: vnode.attrs.size, width: vnode.attrs.size } : null,
      }, m("span.visually-hidden", "Loading"))
    )
  }
}
