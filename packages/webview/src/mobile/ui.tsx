import React from "react";

export function Logo({ size = "big" }: { size?: "big" | "small" }) {
  return (
    <span
      className={`brand-tile ${size === "small" ? "brand-tile--small" : ""}`}
    >
      <img
        src="/m/assets/muse-mark.png"
        width={size === "small" ? 34 : 86}
        height={size === "small" ? 34 : 86}
        alt=""
        draggable={false}
      />
    </span>
  );
}

export function Spinner({ light = false }: { light?: boolean }) {
  return (
    <span
      className={`spinner ${light ? "spinner--light" : ""}`}
      aria-hidden="true"
    />
  );
}

export function TabBar(props: {
  active: "assistant" | "issues";
  onSelect: (tab: "assistant" | "issues") => void;
  issueBadge?: number;
}) {
  return (
    <nav className="tabbar" aria-label="主导航">
      <button
        className={`tab ${props.active === "assistant" ? "active" : ""}`}
        type="button"
        aria-current={props.active === "assistant" ? "page" : undefined}
        onClick={() => props.onSelect("assistant")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </svg>
        <span>助手</span>
      </button>
      <button
        className={`tab ${props.active === "issues" ? "active" : ""}`}
        type="button"
        aria-current={props.active === "issues" ? "page" : undefined}
        onClick={() => props.onSelect("issues")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m9 11 3 3L22 4" />
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
        </svg>
        <span>事项</span>
        {props.issueBadge && props.issueBadge > 0 ? (
          <em className="tab-badge">
            {props.issueBadge > 99 ? "99+" : props.issueBadge}
          </em>
        ) : null}
      </button>
    </nav>
  );
}
