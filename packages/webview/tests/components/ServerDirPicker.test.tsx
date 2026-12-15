/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ServerDirPickerHost } from "../../src/components/dialogs/ServerDirPicker";
import { pickServerDirectory } from "../../src/muse/serverDirPicker";
import type { MuseApiClient } from "../../src/muse/apiClient";

afterEach(() => {
  cleanup();
});

describe("ServerDirPickerHost", () => {
  it("shows the Documents root, disables going above it, and selects a child", async () => {
    const root = "/home/me/Documents";
    const project = `${root}/project`;
    const listDirs = vi.fn(async (requested?: string) => {
      if (requested === project) {
        return {
          path: project,
          parent: root,
          root,
          dirs: [],
        };
      }
      return {
        path: root,
        parent: root,
        root,
        dirs: [{ name: "project", path: project }],
      };
    });
    const api = { listDirs } as unknown as MuseApiClient;
    render(<ServerDirPickerHost api={api} />);

    const pending = pickServerDirectory("/home/me/outside");
    await waitFor(() => {
      expect(screen.getByText(`可选范围：${root}`)).toBeTruthy();
    });
    expect(listDirs).toHaveBeenCalledWith("/home/me/outside");
    expect(screen.getByRole("button", { name: "上一级" })).toBeDisabled();

    fireEvent.click(screen.getByRole("option", { name: "project" }));
    await waitFor(() => {
      expect(listDirs).toHaveBeenLastCalledWith(project);
    });
    expect(screen.getByRole("button", { name: "上一级" })).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "选择当前目录" }));
    await expect(pending).resolves.toBe(project);
  });
});
