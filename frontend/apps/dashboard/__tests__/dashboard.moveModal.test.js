// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@polyfile/core/ui-kit/modal", () => ({
  showModal: vi.fn(),
  closeModal: vi.fn(),
  Modal: { modalHeader: {}, view: () => null },
  ModalsAndBackdrop: { view: () => null },
}));

import { showModal } from "@polyfile/core/ui-kit/modal";
import { DashboardFsNodeList } from "../services/DashboardFsNodeList";
import { openMoveModal } from "../dashboard";
import { MoveFsNodeModal } from "../modals/MoveFsNodeModal";

afterEach(() => {
  vi.mocked(showModal).mockClear();
  DashboardFsNodeList.elements = [];
});

describe("openMoveModal()", () => {
  it("opens the move modal with the whole selection", () => {
    const nodes = [
      { id: "11111111-1111-1111-1111-111111111111" },
      { id: "33333333-3333-3333-3333-333333333333" },
    ];

    openMoveModal(nodes);

    expect(showModal).toHaveBeenCalledWith(MoveFsNodeModal, {
      selectedList: nodes,
    });
  });

  it("falls back to the current dashboard selection", () => {
    const nodes = [{ id: "22222222-2222-2222-2222-222222222222", selected: true }];
    nodes[0].selected = true;
    DashboardFsNodeList.elements = nodes;

    openMoveModal();

    expect(showModal).toHaveBeenCalledWith(MoveFsNodeModal, {
      selectedList: nodes,
    });
  });
});
