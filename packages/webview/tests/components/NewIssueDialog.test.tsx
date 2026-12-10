/** @vitest-environment jsdom */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NewIssueDialog } from "../../src/components/issue/NewIssueDialog";
import type { MuseApiClient } from "../../src/muse/apiClient";

afterEach(() => cleanup());

function mockApi(): MuseApiClient {
  return {
    createIssue: vi.fn().mockResolvedValue({ issue: { id: "i1" } }),
  } as unknown as MuseApiClient;
}

describe("NewIssueDialog type", () => {
  it("默认 work，选中 Bug 后提交带 type", async () => {
    const api = mockApi();
    const onCreated = vi.fn();
    render(
      <NewIssueDialog api={api} onCreated={onCreated} onCancel={vi.fn()} />,
    );
    fireEvent.change(screen.getByTestId("new-issue-title"), {
      target: { value: "修登录" },
    });
    expect(screen.getByTestId("new-issue-type-work")).toBeChecked();
    fireEvent.click(screen.getByTestId("new-issue-type-bug"));
    fireEvent.click(screen.getByTestId("new-issue-submit"));
    await vi.waitFor(() => {
      expect(api.createIssue).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "修登录",
          type: "bug",
        }),
      );
    });
  });
});

describe("NewIssueDialog 编辑模式", () => {
  it("带 issueId 时预填现有字段，保存走 PATCH", async () => {
    const api = {
      getIssue: vi.fn().mockResolvedValue({
        issue: {
          id: "i1",
          title: "旧标题",
          description: "旧描述",
          priority: "p2",
          type: "bug",
        },
      }),
      updateIssue: vi.fn().mockResolvedValue({ issue: { id: "i1" } }),
    } as unknown as MuseApiClient;
    const onSaved = vi.fn();
    render(
      <NewIssueDialog
        api={api}
        issueId="i1"
        onCreated={vi.fn()}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    await vi.waitFor(() => {
      expect(screen.getByTestId("new-issue-title")).toHaveValue("旧标题");
    });
    expect(screen.getByTestId("new-issue-description")).toHaveValue("旧描述");
    expect(screen.getByTestId("new-issue-priority-p2")).toBeChecked();
    expect(screen.getByTestId("new-issue-type-bug")).toBeChecked();

    fireEvent.change(screen.getByTestId("new-issue-title"), {
      target: { value: "新标题" },
    });
    fireEvent.click(screen.getByTestId("new-issue-submit"));
    await vi.waitFor(() => {
      expect(api.updateIssue).toHaveBeenCalledWith(
        "i1",
        expect.objectContaining({ title: "新标题", priority: "p2", type: "bug" }),
      );
    });
    expect(onSaved).toHaveBeenCalled();
  });
});
