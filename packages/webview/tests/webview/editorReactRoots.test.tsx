/** @vitest-environment jsdom */
import React, { useEffect } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Tooltip } from "../../src/components/shared/Tooltip";
import {
  renderInEditorHost,
  unmountDisconnectedEditorHosts,
  unmountEditorHostsIn,
} from "../../src/utils/editorReactRoots";

describe("editor React chip roots", () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  it("unmounts portaled tooltips when the editor host is wiped", async () => {
    const editor = document.createElement("div");
    document.body.appendChild(editor);
    const host = document.createElement("span");
    editor.appendChild(host);

    renderInEditorHost(
      host,
      <Tooltip text="点击查看 leaked.md">
        <span>leaked.md</span>
      </Tooltip>,
    );

    await waitFor(() => {
      expect(host.querySelector(".tooltip-container")).not.toBeNull();
    });
    fireEvent.mouseEnter(host.querySelector(".tooltip-container") as HTMLElement);
    await waitFor(() => {
      expect(document.querySelector(".tooltip-box.visible")).not.toBeNull();
    });

    editor.innerHTML = "";

    await waitFor(() => {
      expect(document.querySelector(".tooltip-box.visible")).toBeNull();
    });

    await act(async () => {
      unmountDisconnectedEditorHosts();
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("unmountEditorHostsIn clears chips still attached to the editor", async () => {
    const editor = document.createElement("div");
    document.body.appendChild(editor);
    const host = document.createElement("span");
    editor.appendChild(host);
    renderInEditorHost(
      host,
      <Tooltip text="chip">
        <span>chip</span>
      </Tooltip>,
    );
    await waitFor(() => {
      expect(host.querySelector(".tooltip-container")).not.toBeNull();
    });
    fireEvent.mouseEnter(host.querySelector(".tooltip-container") as HTMLElement);
    await waitFor(() => {
      expect(document.querySelector(".tooltip-box.visible")).not.toBeNull();
    });

    await act(async () => {
      unmountEditorHostsIn(editor);
    });
    expect(document.querySelector(".tooltip-box.visible")).toBeNull();
  });

  it("defers unmount out of the parent commit so React does not warn", async () => {
    const errors: unknown[][] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      errors.push(args);
    });
    const editor = document.createElement("div");
    document.body.appendChild(editor);
    const host = document.createElement("span");
    editor.appendChild(host);
    renderInEditorHost(host, <span>chip</span>);
    await waitFor(() => {
      expect(host.textContent).toBe("chip");
    });

    function Parent() {
      useEffect(() => () => unmountEditorHostsIn(editor), []);
      return null;
    }

    const view = render(<Parent />);
    act(() => view.unmount());
    await waitFor(() => {
      expect(host.textContent).toBe("");
    });

    expect(
      errors.some((args) =>
        String(args[0]).includes("synchronously unmount"),
      ),
    ).toBe(false);
    errorSpy.mockRestore();
  });
});
