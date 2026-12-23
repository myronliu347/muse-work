import React from "react";
import { Tooltip } from "./Tooltip";
import { displayHomePath } from "../../utils/filePathDisplay";
import { IssueTypeIcon } from "../issue/IssueTypeIcon";
import "./ContextTag.css";

export type ContextTagKind = "file" | "folder" | "image" | "issue" | "selection";

const KIND_ICON: Record<ContextTagKind, string> = {
  file: "codicon-file",
  folder: "codicon-folder",
  image: "codicon-file-media",
  issue: "codicon-issues",
  selection: "codicon-file-code",
};

interface ContextTagProps {
  name: string;
  path: string;
  isImage?: boolean;
  /** Shows a type icon in place of the plain `@` glyph (composer chips). */
  kind?: ContextTagKind;
  /** Issue type (bug / analysis / …) used to pick the issue glyph. */
  issueType?: string;
  onClick?: () => void;
  /** Hover text. Defaults to the path, or "点击查看 {name}" when clickable. */
  tooltip?: string;
}

export const ContextTag: React.FC<ContextTagProps> = ({
  name,
  path,
  isImage,
  kind,
  issueType,
  onClick,
  tooltip,
}) => {
  const isClickable = onClick !== undefined;
  const tip =
    tooltip ?? (isClickable ? `点击查看 ${name}` : displayHomePath(path));

  const handlePreview = (e: React.MouseEvent) => {
    if (isClickable) {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    }
  };

  return (
    <Tooltip text={tip} position="top" wrap={false} className="context-tag-tip">
      <span
        className={`context-tag ${isClickable ? "clickable" : ""} ${isImage ? "is-image" : ""}`}
        onClick={handlePreview}
        aria-label={tip}
        data-path={path}
        data-kind={kind}
      >
        {kind === "issue" ? (
          <span className="context-tag-icon">
            <IssueTypeIcon type={issueType} />
          </span>
        ) : kind ? (
          <i
            className={`codicon ${KIND_ICON[kind]} context-tag-icon`}
            aria-hidden="true"
          />
        ) : (
          <span className="tag-at">@</span>
        )}
        <span className="tag-name">{name}</span>
      </span>
    </Tooltip>
  );
};
