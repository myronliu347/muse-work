import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppContext } from "../appContext.js";
import type { IssueDetail } from "../issue/service.js";
import type { Deliverable } from "../issue/store.js";

export const MOBILE_ARTIFACT_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MOBILE_ARTIFACT_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const MARKDOWN_EXTS = new Set([".md", ".markdown", ".mdown", ".mkd"]);
const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
};

export type MobileArtifactKind =
  | "text"
  | "markdown"
  | "image"
  | "pdf"
  | "too-large"
  | "missing"
  | "unsupported";

export type MobileArtifact = {
  id: string;
  name: string;
  kind: MobileArtifactKind;
  sizeBytes?: number;
  source: "manual" | "task";
  taskId?: string;
  taskTitle?: string;
  note?: string;
  issueId: string;
  issueTitle: string;
};

export type ResolvedMobileArtifact = MobileArtifact & {
  filePath?: string;
};

function encodeArtifactId(issueId: string, filePath: string): string {
  const pathHash = crypto
    .createHash("sha256")
    .update(filePath)
    .digest("base64url")
    .slice(0, 22);
  return Buffer.from(JSON.stringify([issueId, pathHash]), "utf8").toString(
    "base64url",
  );
}

function decodeArtifactId(
  artifactId: string,
): { issueId: string; pathHash: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(artifactId, "base64url").toString("utf8"),
    );
    if (
      Array.isArray(parsed) &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      return { issueId: parsed[0], pathHash: parsed[1] };
    }
  } catch {
    // invalid id
  }
  return undefined;
}

function fallbackWorkdir(ctx: AppContext, detail: IssueDetail): string | undefined {
  const worker = detail.workers.find((item) => item.workdir)?.workdir;
  if (worker) return worker;
  const follow = detail.issue.followSessionId
    ? ctx.store.get(detail.issue.followSessionId)
    : undefined;
  if (follow?.workdir) return follow.workdir;
  return ctx.store.list().find((session) => session.origin === "assistant")
    ?.workdir;
}

function taskWorkdir(detail: IssueDetail, taskId: string | undefined): string | undefined {
  if (!taskId) return undefined;
  let latest: IssueDetail["dispatches"][number] | undefined;
  for (const dispatch of detail.dispatches) {
    if (dispatch.taskId !== taskId) continue;
    if (!latest || dispatch.createdAt > latest.createdAt) latest = dispatch;
  }
  if (!latest) return undefined;
  return detail.workers.find((worker) => worker.id === latest.workerId)?.workdir;
}

function resolveFilePath(
  home: string,
  workdir: string | undefined,
  rawPath: string,
): string | undefined {
  const raw = rawPath.trim();
  if (!raw) return undefined;
  if (raw.startsWith("~/")) return path.join(home, raw.slice(2));
  if (path.isAbsolute(raw)) return path.normalize(raw);
  if (!workdir) return undefined;
  const base = path.resolve(workdir);
  const candidate = path.resolve(base, raw);
  const relative = path.relative(base, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  return candidate;
}

function classify(
  filePath: string | undefined,
  sizeBytes: number | undefined,
  isDirectory: boolean,
): MobileArtifactKind {
  if (filePath === undefined || sizeBytes === undefined) return "missing";
  if (isDirectory) return "unsupported";
  const ext = path.extname(filePath).toLowerCase();
  if (MARKDOWN_EXTS.has(ext)) return "markdown";
  if (ext in IMAGE_MIME) return "image";
  if (ext === ".pdf") return "pdf";
  if (sizeBytes > MOBILE_ARTIFACT_PREVIEW_BYTES) return "too-large";
  return "text";
}

function deliverableToArtifact(
  ctx: AppContext,
  detail: IssueDetail,
  deliverable: Deliverable,
  fallback: string | undefined,
): ResolvedMobileArtifact {
  const workdir =
    (deliverable.taskId ? taskWorkdir(detail, deliverable.taskId) : undefined) ??
    fallback;
  const filePath = resolveFilePath(ctx.home, workdir, deliverable.path);
  let sizeBytes: number | undefined;
  let isDirectory = false;
  if (filePath) {
    try {
      const stat = fs.statSync(filePath);
      sizeBytes = stat.size;
      isDirectory = stat.isDirectory();
    } catch {
      sizeBytes = undefined;
    }
  }
  const source: "manual" | "task" =
    deliverable.source === "manual" ? "manual" : "task";
  return {
    id: encodeArtifactId(detail.issue.id, deliverable.path),
    name: path.basename(deliverable.path),
    kind: classify(filePath, sizeBytes, isDirectory),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    source,
    ...(deliverable.taskId ? { taskId: deliverable.taskId } : {}),
    ...(deliverable.taskTitle ? { taskTitle: deliverable.taskTitle } : {}),
    ...(deliverable.note ? { note: deliverable.note } : {}),
    issueId: detail.issue.id,
    issueTitle: detail.issue.title,
    ...(filePath ? { filePath } : {}),
  };
}

export function listIssueArtifacts(
  ctx: AppContext,
  detail: IssueDetail,
): ResolvedMobileArtifact[] {
  const fallback = fallbackWorkdir(ctx, detail);
  const seen = new Set<string>();
  const artifacts: ResolvedMobileArtifact[] = [];
  for (const deliverable of detail.deliverables) {
    if (!deliverable?.path || seen.has(deliverable.path)) continue;
    seen.add(deliverable.path);
    artifacts.push(deliverableToArtifact(ctx, detail, deliverable, fallback));
  }
  return artifacts;
}

export function toPublicArtifact(
  artifact: ResolvedMobileArtifact,
): MobileArtifact {
  const { filePath: _filePath, ...publicArtifact } = artifact;
  return publicArtifact;
}

export function findMobileArtifact(
  ctx: AppContext,
  artifactId: string,
): ResolvedMobileArtifact | undefined {
  const decoded = decodeArtifactId(artifactId);
  if (!decoded) return undefined;
  let detail: IssueDetail;
  try {
    detail = ctx.issueService.getIssueDetail(decoded.issueId);
  } catch {
    return undefined;
  }
  return listIssueArtifacts(ctx, detail).find(
    (artifact) => artifact.id === artifactId,
  );
}

export type ArtifactPreview =
  | { kind: "text" | "markdown"; content: string }
  | { kind: "image"; mime: string; dataUrl: string };

export async function readArtifactPreview(
  artifact: ResolvedMobileArtifact,
): Promise<
  | { ok: true; preview: ArtifactPreview }
  | {
      ok: false;
      status: 404 | 413 | 415;
      code: "missing" | "too-large" | "binary" | "unsupported";
    }
> {
  if (artifact.kind === "missing" || !artifact.filePath) {
    return { ok: false, status: 404, code: "missing" };
  }
  if (artifact.kind === "too-large") {
    return { ok: false, status: 413, code: "too-large" };
  }
  if (artifact.kind === "pdf" || artifact.kind === "unsupported") {
    return { ok: false, status: 415, code: "unsupported" };
  }
  try {
    const stat = await fs.promises.stat(artifact.filePath);
    if (!stat.isFile()) return { ok: false, status: 415, code: "unsupported" };
    if (stat.size > MOBILE_ARTIFACT_PREVIEW_BYTES) {
      return { ok: false, status: 413, code: "too-large" };
    }
    const bytes = await fs.promises.readFile(artifact.filePath);
    if (artifact.kind === "image") {
      const ext = path.extname(artifact.filePath).toLowerCase();
      const mime = IMAGE_MIME[ext] ?? "application/octet-stream";
      return {
        ok: true,
        preview: {
          kind: "image",
          mime,
          dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
        },
      };
    }
    if (bytes.subarray(0, Math.min(bytes.length, 8192)).includes(0)) {
      return { ok: false, status: 415, code: "binary" };
    }
    return {
      ok: true,
      preview: {
        kind: artifact.kind === "markdown" ? "markdown" : "text",
        content: bytes.toString("utf8"),
      },
    };
  } catch {
    return { ok: false, status: 404, code: "missing" };
  }
}
