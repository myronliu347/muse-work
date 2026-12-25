/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DockDetail } from "../../src/components/desktop/DockDetail";
import type { DesktopIssueGroup } from "../../src/types";
import type { MuseApiClient } from "../../src/muse/apiClient";

const issue = {
  issueId: "issue-1",
  title: "窄屏也要能选择事项",
  status: "pending",
  type: "work",
} as DesktopIssueGroup;

afterEach(() => {
  cleanup();
});

describe("DockDetail narrow empty state", () => {
  it("offers a list toggle and opens the issue rail as a peek overlay", () => {
    const original = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 500,
    });
    try {
      render(
        <DockDetail
          selection={{ kind: "none" }}
          api={{} as MuseApiClient}
          issues={[issue]}
        />,
      );
      const empty = screen.getByTestId("dock-detail-empty");
      expect(empty).toHaveTextContent("选择一个事项查看详情");
      expect(screen.queryByTestId("dock-detail-rail")).toBeNull();

      fireEvent.click(screen.getByTestId("dock-detail-empty-list-toggle"));

      expect(screen.getByTestId("dock-detail-rail")).toBeInTheDocument();
      expect(screen.getByTestId("dock-detail-rail-issue-issue-1")).toBeInTheDocument();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
    }
  });

  it("counts only open issues and lets the completed section collapse", () => {
    const original = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 800,
    });
    try {
      render(
        <DockDetail
          selection={{ kind: "none" }}
          api={{} as MuseApiClient}
          issues={[issue]}
          closedIssues={[
            {
              ...issue,
              issueId: "issue-2",
              title: "已闭环",
              status: "done",
              closedAt: Date.now(),
              updatedAt: Date.now(),
            } as DesktopIssueGroup,
          ]}
        />,
      );

      expect(screen.getByTestId("dock-detail-rail")).toHaveTextContent(/事项\s*1/);
      const toggle = screen.getByTestId("issue-rail-group-done-toggle");
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(toggle).toHaveTextContent(/已完成\s*1/);
      expect(screen.getByTestId("dock-detail-rail-issue-issue-2")).toBeInTheDocument();

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByTestId("dock-detail-rail-issue-issue-2")).toBeNull();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
    }
  });
});
