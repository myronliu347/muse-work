export type ApiResult<T> = {
  ok: boolean;
  status: number;
  data?: T;
};

export async function api<T>(
  path: string,
  init?: RequestInit,
): Promise<ApiResult<T>> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  let data: T | undefined;
  try {
    data = (await response.json()) as T;
  } catch {
    data = undefined;
  }
  return { ok: response.ok, status: response.status, data };
}

export function normalizeCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
}

export function pairCodeFromHash(): string {
  const hash = window.location.hash;
  if (!hash.startsWith("#/pair")) return "";
  const query = hash.indexOf("?");
  if (query < 0) return "";
  return normalizeCode(
    new URLSearchParams(hash.slice(query + 1)).get("code") ?? "",
  );
}

export function clearPairHash(): void {
  try {
    window.history.replaceState(null, "", "/m/");
  } catch {
    window.location.hash = "";
  }
}

export function detectDeviceName(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "Android 手机";
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  return "我的手机";
}

export function formatExpiry(at: number): string {
  return new Date(at).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
