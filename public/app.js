const authPanel = document.getElementById("authPanel");
const downloadDirText = document.getElementById("downloadDirText");
const urlInput = document.getElementById("urlInput");
const parseBtn = document.getElementById("parseBtn");
const downloadBtn = document.getElementById("downloadBtn");
const formHint = document.getElementById("formHint");
const previewBox = document.getElementById("previewBox");
const previewTitle = document.getElementById("previewTitle");
const previewSub = document.getElementById("previewSub");
const qualitySelect = document.getElementById("qualitySelect");
const pageSelectWrap = document.getElementById("pageSelectWrap");
const pageSelect = document.getElementById("pageSelect");
const removeWatermarkCheck = document.getElementById("removeWatermarkCheck");
const watermarkOptions = document.getElementById("watermarkOptions");
const wmPresetSelect = document.getElementById("wmPresetSelect");
const wmCustomInputs = document.getElementById("wmCustomInputs");
const wmX = document.getElementById("wmX");
const wmY = document.getElementById("wmY");
const wmW = document.getElementById("wmW");
const wmH = document.getElementById("wmH");
const taskList = document.getElementById("taskList");
const openFolderBtn = document.getElementById("openFolderBtn");

const WM_PRESETS = {
  standard: { x: 78, y: 1.8, w: 21, h: 9.2 },
  compact: { x: 81, y: 1.8, w: 18, h: 9.0 },
  wide: { x: 72, y: 1.8, w: 27, h: 9.5 },
};

function syncWatermarkUi() {
  const enabled = removeWatermarkCheck.checked;
  watermarkOptions.classList.toggle("hidden", !enabled);
  const preset = wmPresetSelect.value;
  wmCustomInputs.classList.toggle("hidden", preset !== "custom");
  if (WM_PRESETS[preset]) {
    wmX.value = WM_PRESETS[preset].x;
    wmY.value = WM_PRESETS[preset].y;
    wmW.value = WM_PRESETS[preset].w;
    wmH.value = WM_PRESETS[preset].h;
  }
  try {
    localStorage.setItem("bili_rm_wm", enabled ? "1" : "0");
    localStorage.setItem("bili_wm_preset", preset);
  } catch {}
}

function getWatermarkRect() {
  const preset = wmPresetSelect.value;
  if (WM_PRESETS[preset]) return WM_PRESETS[preset];
  return {
    x: Number(wmX.value) || 78,
    y: Number(wmY.value) || 1.8,
    w: Number(wmW.value) || 21,
    h: Number(wmH.value) || 9.2,
  };
}

try {
  if (localStorage.getItem("bili_rm_wm") === "1") removeWatermarkCheck.checked = true;
  const savedPreset = localStorage.getItem("bili_wm_preset");
  if (savedPreset && (WM_PRESETS[savedPreset] || savedPreset === "custom")) {
    wmPresetSelect.value = savedPreset;
  }
} catch {}
syncWatermarkUi();
removeWatermarkCheck.addEventListener("change", syncWatermarkUi);
wmPresetSelect.addEventListener("change", syncWatermarkUi);

const qrModal = document.getElementById("qrModal");
const qrImg = document.getElementById("qrImg");
const qrStatusText = document.getElementById("qrStatusText");
const refreshQrBtn = document.getElementById("refreshQrBtn");
const closeQrBtn = document.getElementById("closeQrBtn");

let qrPollTimer = null;
let parsedUrl = "";

function formatBytes(bytes) {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(2)} MB`;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function setHint(text, isError = false) {
  formHint.textContent = text;
  formHint.classList.toggle("error", isError);
}

async function api(path, options = {}) {
  const resp = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

// --- Auth ---
async function refreshAuthStatus() {
  try {
    const info = await api("/api/auth/status");
    if (info.downloadDir) {
      downloadDirText.textContent = `保存目录：${info.downloadDir}`;
    }
    if (info.loggedIn) {
      const vipBadge = info.vip
        ? `<span class="badge badge-vip">${info.vipLabel || "大会员"}</span>`
        : "";
      authPanel.innerHTML = `
        <span class="badge badge-ok">已登录：${escapeHtml(info.uname)}</span>
        ${vipBadge}
        <button id="logoutBtn" class="btn btn-ghost" type="button">退出</button>
      `;
      document.getElementById("logoutBtn").addEventListener("click", handleLogout);
    } else {
      authPanel.innerHTML = `
        <span class="badge badge-muted">未登录（最高 720P）</span>
        <button id="loginBtn" class="btn btn-primary" style="height:36px;padding:0 14px;" type="button">扫码登录</button>
      `;
      document.getElementById("loginBtn").addEventListener("click", openQrLogin);
    }
  } catch (err) {
    authPanel.innerHTML = `<span class="badge badge-muted">状态检查失败</span>`;
  }
}

async function handleLogout() {
  await api("/api/auth/logout", { method: "POST" });
  await refreshAuthStatus();
}

function stopQrPolling() {
  if (qrPollTimer) {
    clearInterval(qrPollTimer);
    qrPollTimer = null;
  }
}

async function openQrLogin() {
  qrModal.classList.remove("hidden");
  await generateQrCode();
}

function closeQrModal() {
  stopQrPolling();
  qrModal.classList.add("hidden");
}

async function generateQrCode() {
  stopQrPolling();
  refreshQrBtn.classList.add("hidden");
  qrStatusText.textContent = "正在生成二维码...";
  qrImg.removeAttribute("src");
  try {
    const { qrcodeKey, qrDataUrl } = await api("/api/auth/qr", { method: "POST" });
    qrImg.src = qrDataUrl;
    qrStatusText.textContent = "请打开手机 B 站 App 扫码登录";

    qrPollTimer = setInterval(async () => {
      try {
        const res = await api(`/api/auth/poll?key=${encodeURIComponent(qrcodeKey)}`);
        if (res.status === "scanned") {
          qrStatusText.textContent = "已扫码，请在手机上点击「确认登录」";
        } else if (res.status === "expired") {
          stopQrPolling();
          qrStatusText.textContent = "二维码已过期，请点击下方按钮刷新";
          refreshQrBtn.classList.remove("hidden");
        } else if (res.status === "confirmed") {
          stopQrPolling();
          qrStatusText.textContent = "登录成功，Cookie 已保存！";
          await refreshAuthStatus();
          setTimeout(closeQrModal, 700);
        }
      } catch {
        // ignore transient poll error
      }
    }, 2000);
  } catch (err) {
    qrStatusText.textContent = `生成二维码失败：${err.message}`;
    refreshQrBtn.classList.remove("hidden");
  }
}

closeQrBtn.addEventListener("click", closeQrModal);
refreshQrBtn.addEventListener("click", generateQrCode);
qrModal.addEventListener("click", (e) => {
  if (e.target === qrModal) closeQrModal();
});

// --- Parse & Download ---
async function handleParse() {
  const url = urlInput.value.trim();
  if (!url) {
    setHint("请先粘贴 B 站视频网址或 BV 号", true);
    return;
  }
  parseBtn.disabled = true;
  parseBtn.textContent = "解析中...";
  setHint("正在获取视频信息与可用画质...");
  try {
    const info = await api("/api/video/info", {
      method: "POST",
      body: JSON.stringify({ url }),
    });
    parsedUrl = url;
    previewTitle.textContent = info.title;
    previewSub.textContent = `UP 主：${info.owner} · ${info.bvid} · 时长 ${formatDuration(info.duration)}`;

    qualitySelect.innerHTML = "";
    const autoOpt = document.createElement("option");
    autoOpt.value = "";
    autoOpt.textContent = info.qualities.length
      ? `自动最高 (${info.qualities[0].desc})`
      : "自动最高画质";
    qualitySelect.appendChild(autoOpt);
    for (const q of info.qualities) {
      const opt = document.createElement("option");
      opt.value = String(q.qn);
      opt.textContent = q.desc;
      qualitySelect.appendChild(opt);
    }

    if (info.pages && info.pages.length > 1) {
      pageSelect.innerHTML = "";
      for (const p of info.pages) {
        const opt = document.createElement("option");
        opt.value = String(p.page);
        opt.textContent = `P${p.page} ${p.part || ""}`.trim();
        if (p.page === info.page) opt.selected = true;
        pageSelect.appendChild(opt);
      }
      pageSelectWrap.classList.remove("hidden");
    } else {
      pageSelectWrap.classList.add("hidden");
    }

    previewBox.classList.remove("hidden");
    setHint("解析成功！选择画质后点击「下载视频」即可。");
  } catch (err) {
    previewBox.classList.add("hidden");
    setHint(err.message, true);
  } finally {
    parseBtn.disabled = false;
    parseBtn.textContent = "解析画质";
  }
}

async function handleDownload() {
  const url = urlInput.value.trim();
  if (!url) {
    setHint("请先输入 B 站视频网址", true);
    urlInput.focus();
    return;
  }
  downloadBtn.disabled = true;
  try {
    const payload = {
      url,
      removeWatermark: removeWatermarkCheck.checked,
      watermarkRect: removeWatermarkCheck.checked ? getWatermarkRect() : null,
    };
    if (parsedUrl === url && !previewBox.classList.contains("hidden")) {
      if (qualitySelect.value) payload.qn = Number(qualitySelect.value);
      if (!pageSelectWrap.classList.contains("hidden") && pageSelect.value) {
        payload.page = Number(pageSelect.value);
      }
    }
    await api("/api/download", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    setHint("已加入下载队列，请查看下方进度。");
    await refreshTasks();
  } catch (err) {
    setHint(err.message, true);
  } finally {
    downloadBtn.disabled = false;
  }
}

parseBtn.addEventListener("click", handleParse);
downloadBtn.addEventListener("click", handleDownload);
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleDownload();
});
openFolderBtn.addEventListener("click", () => {
  api("/api/open-downloads", { method: "POST" }).catch(() => {});
});

// --- Task List ---
function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderTasks(list) {
  if (!list || list.length === 0) {
    taskList.innerHTML = `<div class="empty-state">暂无下载任务，在上方输入 B 站网址后点击「下载视频」即可开始。</div>`;
    return;
  }
  taskList.innerHTML = list
    .map((t) => {
      const statusClass = t.status === "done" ? "done" : t.status === "error" ? "error" : "";
      const tagClass =
        t.status === "done" ? "tag tag-done" : t.status === "error" ? "tag tag-error" : "tag";
      const statusLabel =
        t.status === "done"
          ? "已完成"
          : t.status === "error"
            ? "失败"
            : `${t.progress || 0}%`;
      const sizeText = t.sizeBytes ? formatBytes(t.sizeBytes) : "";
      return `
        <div class="task-item">
          <div class="task-top">
            <div class="task-title">${escapeHtml(t.title)}</div>
            <div class="task-tags">
              ${t.quality ? `<span class="tag">${escapeHtml(t.quality)}</span>` : ""}
              <span class="${tagClass}">${statusLabel}</span>
            </div>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${statusClass}" style="width: ${t.progress || 0}%"></div>
          </div>
          <div class="task-bottom">
            <span>${escapeHtml(t.stage)}</span>
            <span>${escapeHtml(t.fileName ? `${t.fileName} (${sizeText})` : sizeText)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

async function refreshTasks() {
  try {
    const data = await api("/api/tasks");
    renderTasks(data.tasks);
  } catch {
    // ignore
  }
}

refreshAuthStatus();
refreshTasks();
setInterval(refreshTasks, 1200);
