import m from "mithril";
import {uploadFile} from "../modals/Uploader";

/*
 * Empty directory component
 */
export const FsNodeEmptyDirectoryView = {
  view(vnode) {
    // `canWrite` is only a UX hint from the listing; `false` disables the
    // upload invitation because the backend would reject it anyway.
    const canWrite = vnode.attrs?.fsnodeList?.canWrite !== false;

    return (
      m(".row",
        m(".col-lg-8 .offset-lg-2",
          m(".card text-center mt-2", [
            m("p.card-header bg-primary", "This directory is empty"),
            m(".card-body border border-primary p-4", canWrite ? [
              m("p.card-text text-secondary", "Select files to upload"),
              m("label.btn btn-primary", [
                m("span.fa fa-upload[aria-hidden=true]"), " ", "Upload",
                m("input.d-none[type=file][multiple]", {onchange: uploadFile}),
              ]),
            ] : [
              m("p.card-text.text-secondary", [
                m("i.fa.fa-lock[aria-hidden=true]"),
                " This folder is read-only",
              ]),
            ])
          ])
        )
      )
    )
  }
};
