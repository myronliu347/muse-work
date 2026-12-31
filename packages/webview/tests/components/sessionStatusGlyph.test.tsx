/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { DockDetail } from "../../src/components/desktop/DockDetail";
import { issueGroupActivity } from "../../src/components/session/SessionStatusGlyph";
import type { MuseApiClient } from "../../src/muse/apiClient";
import type { DesktopIssueGroup, DesktopSessionEntry } from "../../src/types";

afterEach(() => {
  cleanup();
});

function session(patch: Partial<DesktopSessionEntry> = {}): DesktopSessionEntry {
  return {
    sessionId: "follow",
    title: "跟进会话",
    lastActiveAt: 1,
    hasWorktree: false,
    ...patch,
  };
}

function group(patch: Partial<DesktopIssueGroup> = {}): DesktopIssueGroup {
  return {
    issueId: "issue-1",
    title: "事项",
    status: "pending",
    sessions: [],
    ...patch,
  };
}

describe("issueGroupActivity", () => {
  it("lets a running worker win over the follow session's unread output", () => {
    const activity = issueGroupActivity(
      group({
        sessions: [
          session({ sessionId: "follow", unreadDone: true }),
          session({ sessionId: "worker", running: true }),
        ],
      }),
    );
    expect(activity.presence).toBe("running");
  });

  it("keeps waiting confirmation above a running worker", () => {
    const activity = issueGroupActivity(
      group({
        sessions: [
          session({ sessionId: "worker", running: true }),
          session({ sessionId: "follow", waitingConfirmation: true }),
        ],
      }),
    );
    expect(activity.presence).toBe("waiting");
  });

  it("uses the live streaming flag for the current issue session", () => {
    const activity = issueGroupActivity(
      group({ sessions: [session({ sessionId: "worker", running: false })] }),
      { currentSessionId: "worker", isStreaming: true },
    );
    expect(activity.presence).toBe("running");
  });

  it("shows loading as soon as the issue is working", () => {
    const activity = issueGroupActivity(
      group({
        status: "working",
        sessions: [session({ sessionId: "worker", running: false })],
      }),
    );
    expect(activity.presence).toBe("running");
  });

  it("only counts unread output from another session", () => {
    const current = issueGroupActivity(
      group({ sessions: [session({ sessionId: "worker", unreadDone: true })] }),
      { currentSessionId: "worker" },
    );
    expect(current.presence).toBeNull();
    const other = issueGroupActivity(
      group({ sessions: [session({ sessionId: "worker", unreadDone: true })] }),
      { currentSessionId: "follow" },
    );
    expect(other.presence).toBe("unread");
  });
});

describe("DockDetail issue rail loading", () => {
  it("renders the running glyph immediately for a working issue", () => {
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
          issues={[
            group({
              status: "working",
              sessions: [session({ sessionId: "worker", running: false })],
            }),
          ]}
          currentSessionId="worker"
          isStreaming={false}
        />,
      );
      const row = screen.getByTestId("dock-detail-rail-issue-issue-1");
      expect(
        within(row).getByTestId("desktop-session-status-running"),
      ).toBeInTheDocument();
    } finally {
      if (original) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
      }
    }
  });

  it("shows the running glyph when a worker runs behind an unread follow session", () => {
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
          issues={[
            group({
              status: "pending",
              sessions: [
                session({ sessionId: "follow", unreadDone: true }),
                session({ sessionId: "worker", running: true }),
              ],
            }),
          ]}
        />,
      );
      const row = screen.getByTestId("dock-detail-rail-issue-issue-1");
      expect(
        within(row).getByTestId("desktop-session-status-running"),
      ).toBeInTheDocument();
    } finally {
      if (original) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
      }
    }
  });
});
