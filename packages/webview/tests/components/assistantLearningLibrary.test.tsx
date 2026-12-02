/** @vitest-environment jsdom */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { AssistantLearningLibrary } from "../../src/components/settings/AssistantLearningLibrary";
import type { MuseApiClient } from "../../src/muse/apiClient";

function mockApi() {
  return {
    getMemoryDreamLearning: vi.fn().mockResolvedValue({
      workdir: "/Users/me/assistant-chat",
      memory: [
        {
          name: "MEMORY.md",
          content:
            "# 记忆索引\n\n- [反馈事项](feedback_x.md) — 一条反馈记忆\n- [另一条记忆](other.md) — 被链接的记忆",
        },
        {
          name: "feedback_x.md",
          content:
            "---\nname: 反馈事项\ndescription: 一条反馈记忆\ntype: feedback\n---\n\n正文内容，见 [另一条记忆](other.md) 和 [外部文档](https://example.com/docs)。",
        },
        {
          name: "other.md",
          content:
            "---\nname: 另一条记忆\ndescription: 被链接的记忆\ntype: feedback\n---\n\n另一条正文。",
        },
      ],
      rules: [],
      skills: [],
    }),
  } as unknown as MuseApiClient & {
    getMemoryDreamLearning: ReturnType<typeof vi.fn>;
  };
}

function renderLibrary() {
  return render(
    <Theme>
      <AssistantLearningLibrary api={mockApi()} />
    </Theme>,
  );
}

describe("AssistantLearningLibrary panel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the library directly instead of a dialog trigger", async () => {
    renderLibrary();

    expect(await screen.findByText("当前助手知识库")).toBeTruthy();
    expect((await screen.findAllByText("反馈事项")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "查看知识库" })).toBeNull();
  });

  it("keeps the memory index first and previews it by default", async () => {
    const { container } = renderLibrary();

    expect(await screen.findByText("当前助手知识库")).toBeTruthy();
    const names = Array.from(
      container.querySelectorAll(".md-library-name"),
    ).map((node) => node.textContent);
    expect(names[0]).toBe("记忆索引");
    expect(names).toContain("反馈事项");

    const preview = container.querySelector(".md-library-preview");
    expect(preview?.textContent).toContain("记忆索引");
  });

  it("follows a relative markdown link to its library item", async () => {
    renderLibrary();

    // The memory index is the default preview; its links must navigate
    // inside the library instead of loading a file:// page into the window.
    const link = await screen.findByRole("link", { name: "另一条记忆" });
    // The click must be cancelled: otherwise the window navigates to a
    // missing file:// page and the whole app blanks out.
    expect(fireEvent.click(link)).toBe(false);

    expect(await screen.findByText("另一条正文。")).toBeTruthy();
    expect(screen.getAllByText("被链接的记忆").length).toBeGreaterThan(0);
  });

  it("opens http markdown links externally", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderLibrary();

    fireEvent.click(await screen.findByRole("button", { name: /反馈事项/ }));
    const link = await screen.findByRole("link", { name: "外部文档" });
    expect(fireEvent.click(link)).toBe(false);

    expect(open).toHaveBeenCalledWith(
      "https://example.com/docs",
      "_blank",
      "noopener,noreferrer",
    );
  });
});
