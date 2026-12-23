import React from "react";
import { FileIcon } from "../panels/FileIcon";
import { fileBaseName, fileLinkKind } from "../../utils/fileLinkKind";
import { displayHomePath } from "../../utils/filePathDisplay";
import "../../styles/FileChip.css";

/**
 * One local file, one chip. Message attachments and issue artifacts share it
 * so a picture looks and opens the same way wherever it is listed.
 */
export function FileChip({
  path,
  closed = false,
  onOpen,
}: {
  path: string;
  /**
   * The file is gone. Still clickable: `onOpen` turns the click into a clear
   * "file missing" explanation instead of silently doing nothing.
   */
  closed?: boolean;
  onOpen: (path: string) => void;
}): React.ReactElement {
  const name = fileBaseName(path);
  const kind = fileLinkKind(path);
  const icon = <FileIcon name={name} className="file-chip-icon" />;
  if (closed) {
    return (
      <button
        type="button"
        className="file-chip file-chip-closed"
        data-testid="file-chip"
        data-path={path}
        title={displayHomePath(path)}
        aria-label={`文件已失效：${name}`}
        onClick={() => onOpen(path)}
      >
        <i className="codicon codicon-warning file-chip-icon" aria-hidden="true" />
        <span className="file-chip-name">{name}</span>
        <span className="file-chip-missing-tag">已失效</span>
      </button>
    );
  }
  const label =
    kind === "image"
      ? `预览 ${name}`
      : kind === "browser"
        ? `在内置浏览器中打开 ${name}`
        : `打开 ${name}`;
  return (
    <button
      type="button"
      className="file-chip"
      data-testid="file-chip"
      data-path={path}
      title={displayHomePath(path)}
      aria-label={label}
      onClick={() => onOpen(path)}
    >
      {icon}
      <span className="file-chip-name">{name}</span>
    </button>
  );
}
