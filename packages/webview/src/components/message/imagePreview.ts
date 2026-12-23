export type PreviewImage = { url: string; alt: string };

/** 全屏看图。同一条消息有多张时可以左右切换。返回的函数可重复调用，用来关掉预览。 */
export function openImagePreview(
  url: string,
  alt: string,
  gallery?: PreviewImage[],
  startIndex?: number,
): () => void {
  const images = gallery && gallery.length > 0 ? gallery : [{ url, alt }];
  let index = startIndex ?? images.findIndex((item) => item.url === url);
  if (index < 0 || index >= images.length) index = 0;

  const modal = document.createElement("div");
  modal.className = "image-preview-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "图片预览");
  // Give focus back to whatever opened the preview when it closes.
  const returnFocus =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  let closed = false;
  const img = document.createElement("img");
  img.src = images[index].url;
  img.alt = images[index].alt;
  img.onclick = (event) => event.stopPropagation();
  let counter: HTMLDivElement | null = null;

  const displayPath = (rawUrl: string): string => {
    try {
      const url = new URL(rawUrl, window.location.origin);
      if (url.pathname === "/fs/image") {
        return decodeURIComponent(url.searchParams.get("path") || "");
      }
    } catch {
      // data: URLs etc. — no filesystem path to show.
    }
    return rawUrl.startsWith("data:") ? "" : rawUrl;
  };

  const errorBox = document.createElement("div");
  errorBox.className = "image-preview-error";
  errorBox.hidden = true;
  const errorTitle = document.createElement("strong");
  errorTitle.textContent = "图片加载失败";
  const errorPath = document.createElement("p");
  errorPath.className = "image-preview-error-path";
  const errorActions = document.createElement("div");
  errorActions.className = "image-preview-error-actions";
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "image-preview-error-action image-preview-error-retry";
  retryBtn.textContent = "重试";
  retryBtn.onclick = (event) => {
    event.stopPropagation();
    clearError();
    img.src = retryUrl(images[index].url);
  };
  const errorCloseBtn = document.createElement("button");
  errorCloseBtn.type = "button";
  errorCloseBtn.className = "image-preview-error-action";
  errorCloseBtn.textContent = "关闭";
  errorCloseBtn.onclick = (event) => {
    event.stopPropagation();
    close();
  };
  errorActions.append(retryBtn, errorCloseBtn);
  errorBox.append(errorTitle, errorPath, errorActions);

  function retryUrl(url: string): string {
    if (url.startsWith("data:")) return url;
    return `${url}${url.includes("?") ? "&" : "?"}_retry=${Date.now()}`;
  }

  function clearError(): void {
    errorBox.hidden = true;
    img.hidden = false;
  }

  img.onload = () => clearError();
  img.onerror = () => {
    if (closed) return;
    img.hidden = true;
    errorPath.textContent = displayPath(images[index].url) || images[index].alt;
    errorBox.hidden = false;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    modal.remove();
    returnFocus?.focus?.();
  };

  const show = (next: number) => {
    index = (next + images.length) % images.length;
    clearError();
    img.src = images[index].url;
    img.alt = images[index].alt;
    if (counter) counter.textContent = `${index + 1} / ${images.length}`;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (images.length < 2) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    show(index + (event.key === "ArrowRight" ? 1 : -1));
  };

  modal.onclick = close;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "image-preview-close";
  closeBtn.setAttribute("aria-label", "关闭图片预览");
  closeBtn.innerHTML = '<i class="codicon codicon-close" aria-hidden="true"></i>';
  closeBtn.onclick = (event) => {
    event.stopPropagation();
    close();
  };

  modal.appendChild(img);
  modal.appendChild(errorBox);
  modal.appendChild(closeBtn);
  if (images.length > 1) {
    for (const [side, delta, label] of [
      ["prev", -1, "上一张"],
      ["next", 1, "下一张"],
    ] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `image-preview-nav image-preview-nav--${side}`;
      button.setAttribute("aria-label", label);
      button.innerHTML = `<i class="codicon codicon-chevron-${side === "prev" ? "left" : "right"}"></i>`;
      button.onclick = (event) => {
        event.stopPropagation();
        show(index + delta);
      };
      modal.appendChild(button);
    }
    counter = document.createElement("div");
    counter.className = "image-preview-count";
    counter.textContent = `${index + 1} / ${images.length}`;
    modal.appendChild(counter);
  }
  // Mount inside the theme-scoped overlay host: the scrim and the control
  // colors are Radix tokens defined on `.radix-themes`, and a body-level
  // modal sits outside them (it painted as a transparent layer).
  const host =
    document.getElementById("muse-overlay-root") ?? document.body;
  host.appendChild(modal);
  closeBtn.focus();
  document.addEventListener("keydown", onKeyDown, true);
  return close;
}
