# HushAI · X 回帖搭子（Chrome Side Panel 插件）

开源仓库：[https://github.com/Xiao0216/x-reply-copilot](https://github.com/Xiao0216/x-reply-copilot)

专为 X（Twitter）评论区打造的轻量 Manifest V3 侧边栏插件。连接本地服务（`http://127.0.0.1:4310`），一键抓取消除 AI 味、贴合中文 X 社区语感的 4 条高互动回复候选，并自带 **RSI（递归自我改进）闭环**。

> **严格 X 合规声明**：本插件 **绝不** 自动点击发送/回复按钮（`tweetButton` / `tweetButtonInline`）、**绝不** 自动点赞、**绝不** 自动关注、**绝不** 在后台爬虫抓取。仅在用户主动点击 `✨ 回帖` 时读取当前标签页可见推文文本，供人工审阅后手动复制或填入草稿框，最终由你本人决定是否点击 Reply。

## 30 秒安装与使用

1. **启动本地后端**（Node >= 20，零 npm 依赖）：
   ```bash
   git clone https://github.com/Xiao0216/x-reply-copilot.git
   cd x-reply-copilot
   npm start
   ```
   > macOS 用户可运行 `npm run install:macos` 注册 `LaunchAgent`，开机自启且关闭终端不断连。
2. **加载浏览器插件**（Chrome / Arc / Edge）：
   - 打开 `chrome://extensions/`
   - 打开右上角 **开发者模式**
   - 点击 **加载已解压的扩展程序**，选择本项目的 `chrome-extension/` 目录
3. **在 X 上使用**：
   - 打开 `https://x.com`，每条推文底部操作栏都会出现 `✨ 回帖` 按钮
   - 支持普通推文、折叠长推、作者连载串（Thread）及 **X 长文（X Articles）**
   - 点击 `✨ 回帖` 自动打开右侧边栏并生成 4 条不同角度回复，支持直接编辑后点 `📋 复制` 或 `✍️ 填入回复框`
4. **引擎切换与 RSI 进化**：
   - 顶栏默认 `自动优先（Helium / CLI）`：按 `agy-helium`（常驻预热约 7s）→ `agy-neon` → `claude-cli` → `codex-cli` → `custom-api` → `builtin` 自动切换
   - 点击右上角 `⚙️` 可接入 DeepSeek / OpenAI / Ollama 等任意 OpenAI 兼容 API（Key 仅保存在本地 `.gitignore` 目录）
   - 点击右上角 `🧬` 打开 RSI 自我进化面板：静默记录改写 Diff 与 `👍`/`👎` 偏好，一键进化规则书并支持一键回滚
   - 内置 **「🥊 去 AI 红蓝对抗」**：跨模型红队盲审（Generator vs Critic）+ 跨帖口癖检测，持续消除隐藏二次/三次 AI 味，受棘轮门禁保护且支持随时回滚
