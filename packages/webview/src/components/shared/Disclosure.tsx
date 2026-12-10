import React, { useState, type ReactNode } from "react";

/**
 * Lightweight disclosure row: a button trigger plus optional preview and an
 * animated-free body. Native <details> cannot keep its open state under a
 * controlled React parent without re-applying `open` on every render.
 */
export function Disclosure({
  title,
  preview,
  defaultOpen = false,
  className,
  testId,
  children,
}: {
  title: ReactNode;
  preview?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  testId?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className} data-testid={testId}>
      <button
        type="button"
        className="disclosure-trigger"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {/* 用 codicon，跟侧栏、面板其它折叠箭头同一套；文字三角在不同字体下
            大小和基线都不一样。 */}
        <i
          className={`codicon codicon-chevron-${open ? "down" : "right"} disclosure-chevron`}
          aria-hidden="true"
        />
        <span className="disclosure-title">{title}</span>
        {preview ? <span className="disclosure-preview">{preview}</span> : null}
      </button>
      {open ? <div className="disclosure-body">{children}</div> : null}
    </div>
  );
}
