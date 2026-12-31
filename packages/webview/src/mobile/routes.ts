export type MobileRoute =
  | { kind: "assistant" }
  | { kind: "issues" }
  | { kind: "issue"; id: string }
  | { kind: "artifact"; id: string };

export function parseMobileRoute(
  hash: string = window.location.hash,
): MobileRoute {
  const raw = hash.replace(/^#\/?/, "");
  const path = raw.split("?")[0] ?? "";
  if (path === "issues") return { kind: "issues" };
  if (path.startsWith("issues/") && path.length > "issues/".length) {
    try {
      return { kind: "issue", id: decodeURIComponent(path.slice(7)) };
    } catch {
      return { kind: "issues" };
    }
  }
  if (path.startsWith("artifacts/") && path.length > "artifacts/".length) {
    try {
      return { kind: "artifact", id: decodeURIComponent(path.slice(10)) };
    } catch {
      return { kind: "issues" };
    }
  }
  return { kind: "assistant" };
}

export function mobileRouteHash(route: MobileRoute): string {
  switch (route.kind) {
    case "assistant":
      return "#/assistant";
    case "issues":
      return "#/issues";
    case "issue":
      return `#/issues/${encodeURIComponent(route.id)}`;
    case "artifact":
      return `#/artifacts/${encodeURIComponent(route.id)}`;
  }
}
