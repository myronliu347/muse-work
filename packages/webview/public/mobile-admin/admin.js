const state = {
  status: null,
  pair: null,
  timer: null,
};

const $ = (id) => document.getElementById(id);

function formatDate(at) {
  return new Date(at).toLocaleString("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function request(path, init) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { ok: response.ok, status: response.status, data };
}

function renderStatus() {
  const status = state.status;
  if (!status) return;
  const pill = $("statePill");
  pill.textContent = status.enabled ? "已开启" : "未开启";
  pill.className = "pill " + (status.enabled ? "ok" : "off");
  $("origin").textContent = status.enabled
    ? status.publicOrigin || "—"
    : "尚未设置 Tailscale 地址";
  $("setupWarning").hidden = Boolean(status.enabled);
  $("generateBtn").disabled = !status.enabled;

  const devices = status.devices || [];
  $("deviceCount").textContent = `${devices.length} 台`;
  const list = $("devices");
  list.replaceChildren();
  if (devices.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "还没有配对的手机。";
    list.appendChild(empty);
    return;
  }
  for (const device of devices) {
    const row = document.createElement("div");
    row.className = "device-row";
    const main = document.createElement("div");
    main.className = "device-main";
    const name = document.createElement("strong");
    name.textContent = device.name;
    const meta = document.createElement("small");
    meta.textContent = `已配对 ${formatDate(device.createdAt)} · 最近在线 ${formatDate(device.lastSeenAt)} · 有效至 ${formatDate(device.expiresAt)}`;
    main.append(name, meta);
    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "secondary-btn";
    revoke.textContent = "撤销";
    revoke.addEventListener("click", async () => {
      if (!window.confirm(`撤销「${device.name}」的访问权限？`)) return;
      revoke.disabled = true;
      await request(`/mobile-admin/api/devices/${encodeURIComponent(device.id)}/revoke`, {
        method: "POST",
      });
      await loadStatus();
    });
    row.append(main, revoke);
    list.appendChild(row);
  }
}

async function loadStatus() {
  try {
    const result = await request("/mobile-admin/api/status");
    if (!result.ok) throw new Error("status failed");
    state.status = result.data;
    renderStatus();
  } catch {
    const pill = $("statePill");
    pill.textContent = "读取失败";
    pill.className = "pill off";
  }
}

function formatCode(code) {
  return code.replace(/(.{4})/, "$1 ");
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function renderPairCountdown() {
  if (!state.pair) return;
  const remaining = Math.max(0, state.pair.expiresAt - Date.now());
  const seconds = Math.ceil(remaining / 1000);
  if (seconds <= 0) {
    $("pairExpiry").textContent = "配对码已过期，请重新生成";
    $("generateBtn").textContent = "生成配对码";
    state.pair = null;
    clearInterval(state.timer);
    return;
  }
  $("pairExpiry").textContent = `还有 ${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, "0")} 秒过期 · 只能使用一次`;
}

function showPair(pair) {
  state.pair = pair;
  $("pairResult").hidden = false;
  $("pairCode").textContent = formatCode(pair.code);
  $("pairUrl").textContent = pair.url;
  $("generateBtn").textContent = "重新生成配对码";
  renderPairCountdown();
  clearInterval(state.timer);
  state.timer = setInterval(renderPairCountdown, 1000);
}

$("refreshBtn").addEventListener("click", loadStatus);

$("generateBtn").addEventListener("click", async () => {
  const error = $("pairError");
  error.hidden = true;
  $("generateBtn").disabled = true;
  const result = await request("/mobile-admin/api/pair-code", { method: "POST" });
  $("generateBtn").disabled = Boolean(state.status && !state.status.enabled);
  if (!result.ok) {
    error.textContent = result.data?.error || "生成配对码失败";
    error.hidden = false;
    $("generateBtn").textContent = "生成配对码";
    return;
  }
  showPair(result.data);
});

$("copyUrlBtn").addEventListener("click", async () => {
  if (!state.pair) return;
  const ok = await copy(state.pair.url);
  $("copyUrlBtn").textContent = ok ? "已复制" : "复制失败";
  setTimeout(() => ($("copyUrlBtn").textContent = "复制链接"), 1600);
});

$("copyCodeBtn").addEventListener("click", async () => {
  if (!state.pair) return;
  const ok = await copy(state.pair.code);
  $("copyCodeBtn").textContent = ok ? "已复制" : "复制失败";
  setTimeout(() => ($("copyCodeBtn").textContent = "复制配对码"), 1600);
});

loadStatus();
