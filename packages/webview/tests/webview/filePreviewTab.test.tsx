import { describe, it, expect } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { renderChatApp } from "./test-utils";
import { usePanelGroupStore } from "../../src/stores/panelGroupStore";

describe("file pane preview button", () => {
  it("brings the preview tab forward from the file pane toolbar", async () => {
    renderChatApp();
    usePanelGroupStore.getState().patchGroup("/mock/workdir", {
      checked: ["file"],
      mounted: ["file"],
      active: "file",
      fileTabs: [
        {
          path: "/mock/workdir/report.html",
          host: "local",
          content: "<html><body>hi</body></html>",
        },
      ],
      activeFilePath: "/mock/workdir/report.html",
    });
    const dock = await screen.findByTestId("desktop-panel-dock");
    const fileTab = within(dock).getByTestId("file-tab");
    // Selecting the file tab puts the shared dock chrome on 文件; opening the
    // preview must move it to 浏览器 instead of leaving the file tab active.
    fireEvent.click(fileTab);
    expect(fileTab).toHaveAttribute("data-active", "true");
    fireEvent.click(within(dock).getByTestId("file-open-in-browser"));
    expect(within(dock).getByTestId("desktop-panel-tab-preview")).toHaveClass(
      "desktop-panel-tab--active",
    );
    expect(usePanelGroupStore.getState().groups["/mock/workdir"].active).toBe("preview");
  });
});
