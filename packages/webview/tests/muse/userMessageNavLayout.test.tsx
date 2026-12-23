import { afterEach, describe, expect, it } from "vitest";
import {
  chatFrameWidth,
  shouldHideUserMessageNav,
} from "../../src/muse/layout";

function setClientWidth(el: HTMLElement, width: number): void {
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    value: width,
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chatFrameWidth", () => {
  it("measures the shrinking message frame, not the outer container with the dock", () => {
    document.body.innerHTML = [
      '<div class="chat-container">',
      '  <div class="desktop-chat-main"></div>',
      "</div>",
    ].join("");
    const container = document.querySelector<HTMLElement>(".chat-container")!;
    const main = container.querySelector<HTMLElement>(".desktop-chat-main")!;
    setClientWidth(container, 1454);
    setClientWidth(main, 852);

    expect(chatFrameWidth(container)).toBe(852);
    // Right dock open: the outer container is still 1454px, but only 852px
    // remain for the message frame, which no longer leaves a gutter for the
    // 28px tick rail. The old container measure kept the rail and overlapped.
    expect(shouldHideUserMessageNav(chatFrameWidth(container), 348)).toBe(true);
    expect(shouldHideUserMessageNav(container.clientWidth, 348)).toBe(false);
  });

  it("falls back to the container when there is no separate chat frame", () => {
    const container = document.createElement("div");
    setClientWidth(container, 640);
    expect(chatFrameWidth(container)).toBe(640);
  });
});

describe("shouldHideUserMessageNav", () => {
  it("hides the rail once the frame has less than 852px after the left inset", () => {
    expect(shouldHideUserMessageNav(1200, 348)).toBe(false); // 852 → fits
    expect(shouldHideUserMessageNav(1199, 348)).toBe(true); // 851 → no gutter
    expect(shouldHideUserMessageNav(852, 0)).toBe(false);
    expect(shouldHideUserMessageNav(851, 0)).toBe(true);
  });
});
