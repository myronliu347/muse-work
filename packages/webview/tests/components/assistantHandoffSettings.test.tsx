/** @vitest-environment jsdom */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Theme } from "@radix-ui/themes";
import { AssistantHandoffSettings } from "../../src/components/settings/AssistantHandoffSettings";
import type {
  AssistantHandoffState,
  MuseApiClient,
} from "../../src/muse/apiClient";

function state(overrides: Partial<AssistantHandoffState> = {}): AssistantHandoffState {
  return {
    version: 1,
    enabled: true,
    hour: 4,
    nextRunAt: Date.now() + 60_000,
    working: false,
    handoffPath: "/Users/me/assistant-chat/HANDOFF.md",
    handoff: "# 交接\n\n- 修复登录 500",
    ...overrides,
  };
}

function mockApi(next: AssistantHandoffState) {
  return {
    getAssistantHandoff: vi.fn().mockResolvedValue(next),
    setAssistantHandoff: vi.fn().mockImplementation(async (patch) => ({
      ...next,
      ...patch,
    })),
    runAssistantHandoff: vi.fn().mockResolvedValue({
      ok: true,
      handoff: next.handoff,
      handoffPath: next.handoffPath,
    }),
  };
}

function renderPanel(api: ReturnType<typeof mockApi>) {
  return render(
    <Theme>
      <AssistantHandoffSettings api={api as unknown as MuseApiClient} />
    </Theme>,
  );
}

describe("AssistantHandoffSettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the switch on by default and turns it off", async () => {
    const api = mockApi(state());
    renderPanel(api);
    await screen.findByText("每天自动收工");
    const toggle = screen.getByRole("switch", { name: "每天自动收工" });
    expect(toggle).toHaveAttribute("data-state", "checked");
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(api.setAssistantHandoff).toHaveBeenCalledWith({ enabled: false }),
    );
  });

  it("runs a manual handoff after confirmation", async () => {
    const api = mockApi(state());
    renderPanel(api);
    await screen.findByRole("button", { name: "立即收工" });
    await userEvent.click(screen.getByRole("button", { name: "立即收工" }));

    expect(await screen.findByTestId("confirm-dialog-overlay")).toBeTruthy();
    expect(api.runAssistantHandoff).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("confirm-dialog-confirm"));
    await waitFor(() => expect(api.runAssistantHandoff).toHaveBeenCalled());
    expect(await screen.findByText(/已换好上下文/)).toBeTruthy();
  });

  it("does not run a manual handoff when the confirmation is cancelled", async () => {
    const api = mockApi(state());
    renderPanel(api);
    await screen.findByRole("button", { name: "立即收工" });
    await userEvent.click(screen.getByRole("button", { name: "立即收工" }));
    await screen.findByTestId("confirm-dialog-overlay");

    await userEvent.click(screen.getByTestId("confirm-dialog-cancel"));
    expect(screen.queryByTestId("confirm-dialog-overlay")).toBeNull();
    expect(api.runAssistantHandoff).not.toHaveBeenCalled();
  });
});
