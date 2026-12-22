/** @vitest-environment jsdom */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import WelcomeView from "../../src/components/chat/WelcomeView";
import { MuseTheme } from "../../src/ui/theme";

function renderWelcome(
  props: Partial<React.ComponentProps<typeof WelcomeView>> = {},
) {
  return render(
    <MuseTheme>
      <WelcomeView
        isAuthenticated
        hasDirectConnectConfig={false}
        onLogin={vi.fn()}
        {...props}
      />
    </MuseTheme>,
  );
}

describe("WelcomeView", () => {
  it("renders the headline without prompt cards", () => {
    renderWelcome({ embedded: true });
    expect(screen.getByTestId("welcome-headline")).toHaveTextContent(
      "今天想让我帮你做些什么？",
    );
    expect(screen.queryByTestId("welcome-cards")).not.toBeInTheDocument();
  });

  it("shows the login CTA when unauthenticated without direct-connect", () => {
    renderWelcome({ isAuthenticated: false, embedded: true });
    expect(screen.getByTestId("welcome-login")).toBeInTheDocument();
    expect(screen.getByText("登 录")).toBeInTheDocument();
    expect(screen.getByText("登录后即可开始使用~")).toBeInTheDocument();
  });

  it("does not paint a wallpaper outside the new-session page", () => {
    renderWelcome({ embedded: false });
    expect(screen.getByTestId("welcome-view")).toBeInTheDocument();
    expect(
      screen.getByTestId("welcome-view").querySelector(".welcome-view-wallpaper"),
    ).toBeNull();
  });
});
