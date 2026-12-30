# bili-downloader

一个本地运行的 B 站高清视频下载器，支持手机 B 站扫码登录并持久化 Cookie、解析视频画质与分 P、可选去除右上角 B 站水印，以及通过 FFmpeg 自动无损封装音视频。

## 功能特性

- **扫码登录持久化**：使用手机 B 站扫码登录，凭证保存在本地 `data/cookies.json`，重启后无需重复扫码，可下载 1080P / 1080P+ / 4K 等高画质视频。
- **多种链接格式**：支持完整视频链接（`bilibili.com/video/BV...`）、`b23.tv` 短链或直接输入 BV 号。
- **画质与分 P 选择**：支持先解析视频信息，再自由选择画质与分 P，或直接按最高可用画质下载。
- **可选去除水印**：支持标准 / 紧凑 / 宽幅 / 自定义区域去除右上角 B 站水印。
- **本地 Web 界面**：轻量零构建前端，启动后在浏览器中即可操作并管理下载任务。

---

## 环境要求

1. **Node.js**：建议使用 **Node.js 20+**（需支持 ESM、顶层 `await` 及 `fetch` / `Headers.getSetCookie`）。
   - 可在终端运行 `node -v` 检查版本，未安装请前往 [Node.js 官网](https://nodejs.org/) 下载 LTS 版本。
2. **FFmpeg**：用于音视频流无损合并（以及去水印重编码）。
   - 程序会按以下顺序自动查找 FFmpeg：
     1. 环境变量 `FFMPEG_PATH` 指定的路径；
     2. 系统 `PATH` 中的 `ffmpeg` 命令（推荐使用，例如 Windows 可用 `winget install Gyan.FFmpeg` 安装，macOS 可用 `brew install ffmpeg`）；
     3. Python 的 `imageio-ffmpeg` 包（如已安装 Python，也可通过 `pip install imageio-ffmpeg` 提供）。

---

## 安装步骤

1. **克隆仓库**

   ```bash
   git clone https://github.com/noAKiRaCat/bili-downloader.git
   cd bili-downloader
   ```

2. **安装依赖**

   ```bash
   npm install
   ```

---

## 启动方法

### 方式一：Windows 一键启动（推荐）

直接双击项目根目录下的 `start.bat`，脚本会自动启动本地服务并打开浏览器访问 `http://127.0.0.1:3456`。

### 方式二：命令行启动

在项目根目录执行：

```bash
npm start
```

或直接运行：

```bash
node server.js
```

启动后，在浏览器中打开：

```text
http://127.0.0.1:3456
```

> **自定义端口**：默认监听 `3456` 端口，可通过设置 `PORT` 环境变量修改：
> - PowerShell：`$env:PORT=8080; npm start`
> - macOS / Linux：`PORT=8080 npm start`

---

## 使用说明

1. **扫码登录（可选，推荐）**
   - 点击页面右上角的登录按钮，使用手机 B 站扫码确认登录。
   - 登录后的 Cookie 仅保存在本机 `data/cookies.json`，不会上传到任何第三方服务器。
2. **解析与下载**
   - 在输入框中粘贴 B 站视频链接、`b23.tv` 短链或 BV 号。
   - 点击 **解析画质** 可预览标题、选择清晰度与分 P；也可直接点击 **下载视频** 按默认最高画质下载。
   - 如需去除右上角水印，可勾选 **去除右上角 B 站水印** 并选择合适的区域预设或自定义百分比坐标。
3. **查看已下载文件**
   - 下载完成的视频保存在项目根目录的 `downloads/` 文件夹中。
   - 也可直接点击页面中的 **打开下载文件夹** 按钮快速定位。

---

## 目录说明

```text
bili-downloader/
├── server.js          # 本地 HTTP 服务与下载/封装逻辑
├── start.bat          # Windows 一键启动脚本
├── public/            # 前端 Web 界面（HTML / CSS / JS）
├── data/              # 运行时自动生成，存放 cookies.json 与临时文件（已忽略）
└── downloads/         # 运行时自动生成，存放下载完成的视频（已忽略）
```
