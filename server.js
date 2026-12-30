import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import QRCode from "qrcode";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3456);
const HOST = "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const COOKIE_FILE = path.join(DATA_DIR, "cookies.json");
const DOWNLOAD_DIR = path.join(__dirname, "downloads");
const TMP_DIR = path.join(DATA_DIR, "tmp");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

await fsp.mkdir(DATA_DIR, { recursive: true });
await fsp.mkdir(DOWNLOAD_DIR, { recursive: true });
await fsp.mkdir(TMP_DIR, { recursive: true });

// --- Cookie Store ---
let cookieMap = {};

function loadCookies() {
  try {
    if (fs.existsSync(COOKIE_FILE)) {
      const raw = fs.readFileSync(COOKIE_FILE, "utf-8");
      cookieMap = JSON.parse(raw) || {};
    }
  } catch {
    cookieMap = {};
  }
}

async function saveCookies() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(COOKIE_FILE, JSON.stringify(cookieMap, null, 2), "utf-8");
}

function getCookieHeader() {
  return Object.entries(cookieMap)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function mergeSetCookies(headers) {
  const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  let changed = false;
  for (const item of list) {
    const first = item.split(";")[0];
    const eq = first.indexOf("=");
    if (eq > 0) {
      const k = first.slice(0, eq).trim();
      const v = first.slice(eq + 1).trim();
      if (k && v) {
        cookieMap[k] = v;
        changed = true;
      }
    }
  }
  return changed;
}

loadCookies();

// --- FFmpeg Discovery ---
let cachedFfmpegPath = null;

function findFfmpeg() {
  if (cachedFfmpegPath && fs.existsSync(cachedFfmpegPath)) {
    return cachedFfmpegPath;
  }
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    cachedFfmpegPath = process.env.FFMPEG_PATH;
    return cachedFfmpegPath;
  }
  // 1. Check PATH
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(cmd, ["ffmpeg"], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
    const first = out.split(/\r?\n/).find((l) => l.trim());
    if (first && fs.existsSync(first.trim())) {
      cachedFfmpegPath = first.trim();
      return cachedFfmpegPath;
    }
  } catch {
    // ignore
  }
  // 2. Check Python imageio_ffmpeg
  try {
    const out = execFileSync(
      "python",
      ["-c", "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }
    ).trim();
    if (out && fs.existsSync(out)) {
      cachedFfmpegPath = out;
      return cachedFfmpegPath;
    }
  } catch {
    // ignore
  }
  return null;
}

// --- Bilibili Helpers ---
function biliHeaders(extra = {}) {
  const h = {
    "User-Agent": UA,
    Referer: "https://www.bilibili.com/",
    Origin: "https://www.bilibili.com",
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    ...extra,
  };
  const cookie = getCookieHeader();
  if (cookie) h.Cookie = cookie;
  return h;
}

async function ensureBuvid() {
  if (cookieMap.buvid3) return;
  try {
    const resp = await fetch("https://www.bilibili.com/", {
      headers: { "User-Agent": UA, "Accept-Language": "zh-CN,zh;q=0.9" },
    });
    if (mergeSetCookies(resp.headers)) {
      await saveCookies();
    }
  } catch {
    // ignore
  }
}

async function extractVideoId(input) {
  let text = String(input || "").trim();
  if (!text) throw new Error("请输入 B 站视频链接或 BV 号");

  // Extract URL if user pasted share text like "【标题】 https://b23.tv/xxx"
  const urlMatch = text.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    text = urlMatch[0];
  } else if (/^(www\.)?(bilibili\.com|b23\.tv)\//i.test(text)) {
    text = "https://" + text;
  }

  // Resolve b23.tv short links
  if (/b23\.tv/i.test(text)) {
    const resp = await fetch(text, {
      method: "GET",
      redirect: "follow",
      headers: { "User-Agent": UA },
    });
    text = resp.url || text;
  }

  let page = 1;
  try {
    const parsed = new URL(text);
    const pParam = Number(parsed.searchParams.get("p"));
    if (Number.isInteger(pParam) && pParam > 0) page = pParam;
  } catch {
    // ignore if raw BV
  }

  const bvMatch = text.match(/(BV[0-9A-Za-z]{10})/);
  if (bvMatch) {
    return { bvid: bvMatch[1], page };
  }
  const avMatch = text.match(/av(\d+)/i);
  if (avMatch) {
    return { aid: avMatch[1], page };
  }

  throw new Error("无法识别有效的 B 站视频链接或 BV 号");
}

function sanitizeFilename(name) {
  return (
    String(name || "video")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .trim()
      .replace(/\.+$/, "") || "video"
  );
}

async function fetchVideoMetadata(input, requestedPage) {
  await ensureBuvid();
  const idInfo = await extractVideoId(input);
  const pageNum = Number(requestedPage) > 0 ? Number(requestedPage) : idInfo.page;
  const query = idInfo.bvid ? `bvid=${idInfo.bvid}` : `aid=${idInfo.aid}`;

  const resp = await fetch(`https://api.bilibili.com/x/web-interface/view?${query}`, {
    headers: biliHeaders(),
  });
  const json = await resp.json();
  if (json.code !== 0 || !json.data) {
    throw new Error(json.message || `获取视频信息失败 (code=${json.code})`);
  }

  const d = json.data;
  const pages = (d.pages || []).map((p) => ({
    page: p.page,
    cid: p.cid,
    part: p.part,
    duration: p.duration,
  }));
  const selectedPage = pages.find((p) => p.page === pageNum) || pages[0] || {
    page: 1,
    cid: d.cid,
    part: "",
    duration: d.duration,
  };

  // Query playurl to inspect available qualities
  const playResp = await fetch(
    `https://api.bilibili.com/x/player/playurl?bvid=${d.bvid}&cid=${selectedPage.cid}&qn=127&fnval=4048&fnver=0&fourk=1`,
    { headers: biliHeaders({ Referer: `https://www.bilibili.com/video/${d.bvid}/` }) }
  );
  const playJson = await playResp.json();
  if (playJson.code !== 0 || !playJson.data) {
    throw new Error(playJson.message || `获取播放地址失败 (code=${playJson.code})`);
  }

  const pdata = playJson.data;
  const acceptQ = pdata.accept_quality || [];
  const acceptDesc = pdata.accept_description || [];
  const dashVideos = pdata.dash?.video || [];
  const availableIds = new Set(dashVideos.map((v) => v.id));

  const qualities = acceptQ
    .map((qn, idx) => ({
      qn,
      desc: acceptDesc[idx] || `${qn}`,
      available: availableIds.size === 0 ? qn <= (pdata.quality || 64) : availableIds.has(qn),
    }))
    .filter((q) => q.available);

  return {
    bvid: d.bvid,
    title: d.title,
    pic: d.pic,
    owner: d.owner?.name || "",
    duration: selectedPage.duration || d.duration || 0,
    page: selectedPage.page,
    cid: selectedPage.cid,
    pages,
    qualities,
    pdata,
  };
}

// --- Task Queue ---
const tasks = new Map();

function getTaskList() {
  return Array.from(tasks.values()).sort((a, b) => b.createdAt - a.createdAt);
}

async function downloadStreamToFile(urls, destPath, referer, onProgress) {
  const ordered = [...urls].filter(Boolean).sort((a, b) => {
    const score = (u) => (u.includes("mcdn.bilivideo") ? 2 : u.includes("xy") ? 1 : 0);
    return score(a) - score(b);
  });

  const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB per Range request
  let lastErr = null;

  for (const url of ordered) {
    try {
      const baseHeaders = {
        "User-Agent": UA,
        Referer: referer,
        Accept: "*/*",
      };

      // Probe & fetch first chunk with Range header (required by Bilibili overseas/Akamai CDN)
      const firstResp = await fetch(url, {
        headers: { ...baseHeaders, Range: `bytes=0-${CHUNK_SIZE - 1}` },
      });
      if (!firstResp.ok && firstResp.status !== 206) {
        throw new Error(`HTTP ${firstResp.status}`);
      }

      const fileStream = fs.createWriteStream(destPath);
      let downloaded = 0;

      const writeBody = async (resp, totalSize) => {
        const nodeReadable = Readable.fromWeb(resp.body);
        await new Promise((resolve, reject) => {
          nodeReadable.on("data", (chunk) => {
            downloaded += chunk.length;
            if (onProgress) onProgress(downloaded, totalSize);
          });
          nodeReadable.on("error", reject);
          fileStream.on("error", reject);
          nodeReadable.on("end", resolve);
          nodeReadable.pipe(fileStream, { end: false });
        });
      };

      try {
        if (firstResp.status === 200) {
          const total = Number(firstResp.headers.get("content-length") || 0);
          await writeBody(firstResp, total);
        } else {
          // 206 Partial Content
          const cr = firstResp.headers.get("content-range") || "";
          const match = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
          const total = match ? Number(match[3]) : Number(firstResp.headers.get("content-length") || 0);
          await writeBody(firstResp, total);

          while (total > 0 && downloaded < total) {
            const start = downloaded;
            const end = Math.min(total - 1, start + CHUNK_SIZE - 1);
            const chunkResp = await fetch(url, {
              headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
            });
            if (chunkResp.status !== 206 && chunkResp.status !== 200) {
              throw new Error(`HTTP ${chunkResp.status} at byte ${start}`);
            }
            await writeBody(chunkResp, total);
          }
        }
      } finally {
        await new Promise((resolve) => fileStream.end(resolve));
      }

      return downloaded;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`所有镜像节点均下载失败: ${lastErr?.message || lastErr}`);
}

function runFfmpeg(ffmpegPath, args, onTimeSeconds) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (stderr.length > 8000) stderr = stderr.slice(-4000);
      if (onTimeSeconds) {
        const m = text.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (m) {
          const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
          onTimeSeconds(secs);
        }
      }
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-400)}`));
    });
  });
}

function buildDelogoFilter(videoW, videoH, rectPct) {
  const W = Math.max(64, Number(videoW) || 1920);
  const H = Math.max(64, Number(videoH) || 1080);
  const rx = Number.isFinite(Number(rectPct?.x)) ? Number(rectPct.x) : 78;
  const ry = Number.isFinite(Number(rectPct?.y)) ? Number(rectPct.y) : 1.8;
  const rw = Number.isFinite(Number(rectPct?.w)) ? Number(rectPct.w) : 21;
  const rh = Number.isFinite(Number(rectPct?.h)) ? Number(rectPct.h) : 9.2;

  const x = Math.max(1, Math.min(W - 4, Math.round((rx / 100) * W)));
  const y = Math.max(1, Math.min(H - 4, Math.round((ry / 100) * H)));
  const w = Math.max(2, Math.min(W - x - 1, Math.round((rw / 100) * W)));
  const h = Math.max(2, Math.min(H - y - 1, Math.round((rh / 100) * H)));
  return `delogo=x=${x}:y=${y}:w=${w}:h=${h}`;
}

async function executeDownloadTask(task, urlInput, options = {}) {
  const { qn: requestedQn, page: requestedPage, removeWatermark = false, watermarkRect = null } = options;
  const tmpVideo = path.join(TMP_DIR, `${task.id}_video.m4s`);
  const tmpAudio = path.join(TMP_DIR, `${task.id}_audio.m4s`);
  try {
    task.status = "fetching";
    task.stage = "正在解析视频信息...";
    const info = await fetchVideoMetadata(urlInput, requestedPage);

    task.title = info.title;
    task.bvid = info.bvid;
    const referer = `https://www.bilibili.com/video/${info.bvid}/`;
    const pdata = info.pdata;
    const dash = pdata.dash;

    const qMap = new Map();
    (pdata.accept_quality || []).forEach((q, i) => {
      qMap.set(q, (pdata.accept_description || [])[i] || `${q}`);
    });

    const pageSuffix = info.pages.length > 1 ? ` P${info.page}` : "";
    const wmSuffix = removeWatermark ? " [无水印]" : "";

    if (dash && dash.video && dash.video.length > 0) {
      const ffmpegPath = findFfmpeg();
      if (!ffmpegPath) {
        throw new Error("未找到 ffmpeg，请先安装 ffmpeg 或 Python imageio-ffmpeg");
      }

      // Select video stream
      let candidates = dash.video;
      if (requestedQn) {
        const matched = candidates.filter((v) => v.id === Number(requestedQn));
        if (matched.length > 0) candidates = matched;
      }
      const codecPref = (c = "") =>
        c.startsWith("avc") ? 2 : c.startsWith("hev") || c.startsWith("hvc") ? 1 : 0;

      candidates.sort((a, b) => {
        if (b.id !== a.id) return b.id - a.id;
        if ((b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0);
        if (codecPref(b.codecs) !== codecPref(a.codecs)) return codecPref(b.codecs) - codecPref(a.codecs);
        return (b.bandwidth || 0) - (a.bandwidth || 0);
      });

      const bestVideo = candidates[0];
      const vUrls = [bestVideo.baseUrl || bestVideo.base_url, ...(bestVideo.backupUrl || bestVideo.backup_url || [])];

      // Select audio stream
      const audioCandidates = [...(dash.audio || [])];
      if (dash.flac?.audio) audioCandidates.push(dash.flac.audio);
      audioCandidates.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
      const bestAudio = audioCandidates[0];
      const aUrls = bestAudio
        ? [bestAudio.baseUrl || bestAudio.base_url, ...(bestAudio.backupUrl || bestAudio.backup_url || [])]
        : [];

      const qDesc = qMap.get(bestVideo.id) || `${bestVideo.height}P`;
      task.quality = `${qDesc} (${bestVideo.width}x${bestVideo.height})${removeWatermark ? " · 去水印" : ""}`;
      task.status = "downloading";
      task.stage = `正在下载视频流 (${qDesc})...`;

      const vMaxPct = removeWatermark ? 50 : 75;
      const aMaxPct = removeWatermark ? 65 : 90;

      await downloadStreamToFile(vUrls, tmpVideo, referer, (done, total) => {
        if (total > 0) {
          task.progress = Math.min(vMaxPct, Math.round((done / total) * vMaxPct));
        }
      });

      if (aUrls.length > 0) {
        task.stage = "正在下载音频流...";
        task.progress = vMaxPct + 1;
        await downloadStreamToFile(aUrls, tmpAudio, referer, (done, total) => {
          if (total > 0) {
            task.progress = vMaxPct + Math.min(aMaxPct - vMaxPct, Math.round((done / total) * (aMaxPct - vMaxPct)));
          }
        });
      }

      task.status = "merging";
      task.stage = removeWatermark ? "正在去除水印并合并视频..." : "正在使用 ffmpeg 无损合并...";
      task.progress = aMaxPct + 2;

      const outName = `${sanitizeFilename(info.title)}${pageSuffix} [${info.bvid}] [${sanitizeFilename(qDesc)}]${wmSuffix}.mp4`;
      const outPath = path.join(DOWNLOAD_DIR, outName);

      const videoArgs = removeWatermark
        ? [
            "-vf",
            buildDelogoFilter(bestVideo.width, bestVideo.height, watermarkRect),
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "faster",
            "-pix_fmt",
            "yuv420p",
          ]
        : ["-c:v", "copy"];

      const onEncodeTime =
        removeWatermark && info.duration > 0
          ? (secs) => {
              const ratio = Math.max(0, Math.min(1, secs / info.duration));
              task.progress = Math.min(99, aMaxPct + 2 + Math.round(ratio * (98 - aMaxPct - 2)));
              task.stage = `正在去除水印 (${Math.round(ratio * 100)}%)...`;
            }
          : null;

      if (aUrls.length > 0) {
        try {
          await runFfmpeg(
            ffmpegPath,
            ["-y", "-i", tmpVideo, "-i", tmpAudio, ...videoArgs, "-c:a", "copy", "-movflags", "+faststart", outPath],
            onEncodeTime
          );
        } catch {
          // Fallback if FLAC audio cannot be muxed directly into MP4
          task.stage = removeWatermark
            ? "正在去除水印并转码音频为 320k AAC..."
            : "无损封装音频不兼容，正在转为 320k AAC...";
          await runFfmpeg(
            ffmpegPath,
            [
              "-y",
              "-i",
              tmpVideo,
              "-i",
              tmpAudio,
              ...videoArgs,
              "-c:a",
              "aac",
              "-b:a",
              "320k",
              "-movflags",
              "+faststart",
              outPath,
            ],
            onEncodeTime
          );
        }
      } else {
        await runFfmpeg(
          ffmpegPath,
          ["-y", "-i", tmpVideo, ...videoArgs, "-movflags", "+faststart", outPath],
          onEncodeTime
        );
      }

      const stat = await fsp.stat(outPath);
      task.fileName = outName;
      task.filePath = outPath;
      task.sizeBytes = stat.size;
      task.progress = 100;
      task.status = "done";
      task.stage = "下载完成";
    } else if (pdata.durl && pdata.durl.length > 0) {
      // Fallback single-file MP4
      const qDesc = qMap.get(pdata.quality) || "720P";
      task.quality = qDesc;
      task.status = "downloading";
      task.stage = `正在下载 (${qDesc})...`;
      const outName = `${sanitizeFilename(info.title)}${pageSuffix} [${info.bvid}] [${sanitizeFilename(qDesc)}].mp4`;
      const outPath = path.join(DOWNLOAD_DIR, outName);
      const dUrls = [pdata.durl[0].url, ...(pdata.durl[0].backup_url || [])];
      await downloadStreamToFile(dUrls, outPath, referer, (done, total) => {
        if (total > 0) task.progress = Math.min(99, Math.round((done / total) * 100));
      });
      const stat = await fsp.stat(outPath);
      task.fileName = outName;
      task.filePath = outPath;
      task.sizeBytes = stat.size;
      task.progress = 100;
      task.status = "done";
      task.stage = "下载完成";
    } else {
      throw new Error("未能获取到可用的视频流地址");
    }
  } catch (err) {
    task.status = "error";
    task.stage = err.message || "下载失败";
  } finally {
    await fsp.rm(tmpVideo, { force: true }).catch(() => {});
    await fsp.rm(tmpAudio, { force: true }).catch(() => {});
  }
}

// --- HTTP Server ---
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf-8");
  return text ? JSON.parse(text) : {};
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const pathname = reqUrl.pathname;

    // --- API Routes ---
    if (pathname === "/api/auth/status" && req.method === "GET") {
      if (!cookieMap.SESSDATA) {
        return sendJson(res, 200, {
          loggedIn: false,
          ffmpegAvailable: Boolean(findFfmpeg()),
          downloadDir: DOWNLOAD_DIR,
        });
      }
      const resp = await fetch("https://api.bilibili.com/x/web-interface/nav", {
        headers: biliHeaders(),
      });
      const json = await resp.json();
      const d = json.data || {};
      return sendJson(res, 200, {
        loggedIn: Boolean(d.isLogin),
        uname: d.uname || "",
        mid: d.mid || 0,
        vip: Boolean(d.vipStatus === 1),
        vipLabel: d.vip_label?.text || "",
        ffmpegAvailable: Boolean(findFfmpeg()),
        downloadDir: DOWNLOAD_DIR,
      });
    }

    if (pathname === "/api/auth/qr" && req.method === "POST") {
      const resp = await fetch("https://passport.bilibili.com/x/passport-login/web/qrcode/generate", {
        headers: { "User-Agent": UA, Referer: "https://www.bilibili.com/" },
      });
      const json = await resp.json();
      if (json.code !== 0 || !json.data) {
        return sendJson(res, 502, { error: "生成二维码失败", detail: json });
      }
      const qrDataUrl = await QRCode.toDataURL(json.data.url, { width: 260, margin: 2 });
      return sendJson(res, 200, {
        qrcodeKey: json.data.qrcode_key,
        qrDataUrl,
      });
    }

    if (pathname === "/api/auth/poll" && req.method === "GET") {
      const key = reqUrl.searchParams.get("key");
      if (!key) return sendJson(res, 400, { error: "缺少 qrcode key" });

      const resp = await fetch(
        `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`,
        { headers: { "User-Agent": UA, Referer: "https://www.bilibili.com/" } }
      );
      const json = await resp.json();
      const d = json.data || {};

      if (json.code === 0 && d.code === 0) {
        mergeSetCookies(resp.headers);
        // Also extract fallback cookies from callback URL if present
        if (d.url) {
          try {
            const cb = new URL(d.url);
            for (const [k, v] of cb.searchParams.entries()) {
              if (["SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5"].includes(k) && v) {
                cookieMap[k] = v;
              }
            }
          } catch {
            // ignore
          }
        }
        await ensureBuvid();
        await saveCookies();
        return sendJson(res, 200, { status: "confirmed", message: "登录成功，Cookie 已永久保存到本地" });
      }

      // 86101: waiting, 86090: scanned waiting confirm, 86038: expired
      const statusMap = { 86101: "waiting", 86090: "scanned", 86038: "expired" };
      return sendJson(res, 200, {
        status: statusMap[d.code] || "waiting",
        code: d.code,
        message: d.message || "",
      });
    }

    if (pathname === "/api/auth/logout" && req.method === "POST") {
      cookieMap = {};
      await fsp.rm(COOKIE_FILE, { force: true }).catch(() => {});
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/api/video/info" && req.method === "POST") {
      const body = await readJsonBody(req);
      const info = await fetchVideoMetadata(body.url, body.page);
      return sendJson(res, 200, {
        bvid: info.bvid,
        title: info.title,
        pic: info.pic,
        owner: info.owner,
        duration: info.duration,
        page: info.page,
        pages: info.pages,
        qualities: info.qualities,
      });
    }

    if (pathname === "/api/download" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (!body.url || !String(body.url).trim()) {
        return sendJson(res, 400, { error: "请输入 B 站视频网址" });
      }
      const id = crypto.randomBytes(6).toString("hex");
      const task = {
        id,
        url: String(body.url).trim(),
        title: String(body.url).trim(),
        bvid: "",
        quality: "",
        status: "queued",
        stage: "准备开始...",
        progress: 0,
        fileName: "",
        filePath: "",
        sizeBytes: 0,
        createdAt: Date.now(),
      };
      tasks.set(id, task);
      // Run asynchronously
      executeDownloadTask(task, body.url, {
        qn: body.qn,
        page: body.page,
        removeWatermark: Boolean(body.removeWatermark),
        watermarkRect: body.watermarkRect || null,
      });
      return sendJson(res, 200, { task });
    }

    if (pathname === "/api/tasks" && req.method === "GET") {
      return sendJson(res, 200, { tasks: getTaskList(), downloadDir: DOWNLOAD_DIR });
    }

    if (pathname === "/api/open-downloads" && req.method === "POST") {
      if (process.platform === "win32") {
        spawn("explorer.exe", [DOWNLOAD_DIR], { detached: true, stdio: "ignore" }).unref();
      }
      return sendJson(res, 200, { ok: true, downloadDir: DOWNLOAD_DIR });
    }

    // --- Static Files ---
    const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
    if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not Found");
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(safePath).pipe(res);
  } catch (err) {
    sendJson(res, 500, { error: err.message || "服务器内部错误" });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Bilibili Downloader running at http://${HOST}:${PORT}`);
  console.log(`Downloads folder: ${DOWNLOAD_DIR}`);
  console.log(`FFmpeg: ${findFfmpeg() || "NOT FOUND"}`);
});
