# X Reply Copilot（X 回帖搭子）— 零依赖本地侧边栏 + RSI 自我进化评论搭档

> **English TL;DR**: A zero-dependency Chrome/Arc/Edge MV3 Side Panel extension + local Node.js (`>=20`) server that turns any X (Twitter) post, thread, or X Article into **4 natural, de-AI'd Chinese/English replies** in **~7 seconds** using local CLIs (`agy` Gemini Helium/Neon, Claude Code, Codex CLI) or any OpenAI-compatible API — complete with a **Recursive Self-Improvement (RSI)** closed loop (silent edit-diff telemetry, 0–100 human-feel scorer, ratchet-gated rulebook evolution, and 1-click snapshot rollback). **Strictly human-in-the-loop: NEVER auto-posts, auto-likes, or auto-follows.**

---

> ### ⚠️ 严格 X 平台合规声明（Human-in-the-Loop）
> 本工具**严格遵守 X 平台规则**：
> - ❌ **绝不**自动点击发送/回复按钮（`tweetButton` / `tweetButtonInline`）
> - ❌ **绝不**自动点赞、自动关注、自动刷量
> - ❌ **绝不**在后台静默爬虫抓包
> - ✅ 仅在你主动点击 `✨ 回帖` 时读取当前标签页可见文本，生成 4 条草稿供你审阅、修改，手动点击复制或填入回复框后，**由你本人最终决定是否点击 Reply**。

---

## 核心亮点

1. **零 npm 依赖 · 30 秒开跑**：纯原生 Node.js（`>=20` ESM）+ 原生 Chrome Manifest V3 Side Panel，无需 `npm install`，本地 `127.0.0.1:4310` 一键启动。
2. **常驻预热 CLI 池 · 27.3s 压到 7.05s**：支持本机免 Key CLI（`agy` Gemini Helium/Neon、`claude`、`codex`）与任意 OpenAI 兼容 API（DeepSeek / OpenAI / Ollama / OpenRouter）。内置 `stream-json` 常驻预热进程池 + Prompt Cache 复用，端到端响应提速约 **3.5 倍**。
3. **完整适配 X 长文与连载串**：不只是短推文——完整支持 **X Articles（X 长文阅读页与时间线卡片）**、折叠长推安全原地展开、同作者连载串（Thread）合并，后端自动保留「前 3,800 字 + 后 2,000 字」绝不裁断结尾提问。
4. **真正的 RSI（递归自我改进）闭环**：
   - 静默采集你的真实采纳、手动改写 Diff（Edit Distance）以及 `👍`/`👎` 微反馈；
   - 每次生成自带 **0–100 活人分体检**（抓 AI 腔、抓跨会话 `😂` 复读漂移、抓字数失衡）；
   - 一键进化仅修改 `rules/reply_humanizer_zh.md` 里的受控区间（`<!-- RSI:LEARNED_RULES -->` & `<!-- RSI:SAMPLES -->`），通过 **棘轮评估门禁（Ratchet Gate）** 才晋升，且自动备份完整快照支持 **一键回滚**。

---

## 效果与架构实拍

### 1. X 侧边栏实测（`✨ 回帖` 一键出 4 条高互动活人回复）
![Side Panel Live Showcase](docs/01_sidepanel_live.png)

### 2. `🧬` RSI 自我进化面板（真实 Cycle 1 实测：`v0 → v1`，`90.0 → 97.6`）
![RSI Evolution Drawer](docs/02_rsi_drawer.png)

### 3. 整体技术架构（Chrome MV3 薄壳 + 常驻预热引擎池 + 4 层 RSI 闭环）
![Architecture Diagram](docs/03_rsi_architecture.png)

---

## 30 秒快速上手（Quickstart）

### 第 1 步：克隆并启动本地服务（零依赖，无需 `npm install`）

```bash
git clone https://github.com/Xiao0216/x-reply-copilot.git
cd x-reply-copilot
npm start
```

> **macOS 强烈推荐（开机自启 + 关终端不断连）**：
> ```bash
> npm run install:macos
> # 卸载：npm run uninstall:macos
> ```

### 第 2 步：加载 Chrome / Arc / Edge 插件

1. 浏览器地址栏打开 `chrome://extensions/`
2. 打开右上角 **开发者模式（Developer Mode）**
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本仓库下的 `chrome-extension/` 文件夹
4. 打开 `https://x.com`，每条推文底部操作栏都会出现 `✨ 回帖` 按钮，点击即可打开右侧边栏！

### 第 3 步：选择你的 AI 引擎（本机免 Key 或自定义 API）

- **自动优先（推荐）**：本机若已登录 `agy`（Gemini Helium / Neon）、`claude`（Claude Code）或 `codex`（Codex CLI），免填任何 API Key 开箱即用；异常时自动按优先级降级：
  `agy-helium` → `agy-neon` → `claude-cli` → `codex-cli` → `custom-api` → `builtin`
- **自定义 API（DeepSeek / OpenAI / Ollama 等）**：点击插件右上角 `⚙️`，填入 `Base URL`、`Model`、`API Key` 并保存（Key 仅保存在本地 `data/ai/config.json`，已在 `.gitignore` 中永不上传）。

---

## 真实引擎耗时实测（macOS 本地）

| 引擎 | 模型 / 机制 | 实测耗时 | 特点 |
| --- | --- | --- | --- |
| **`agy-helium`（默认首选）** | `gemini-helium-low` + `stream-json` 常驻预热池 | **7.05s – 8.47s** | 极速、支持 Prompt Cache 复用，日常刷推首选 |
| `agy-neon` | `gemini-4-neon-low` | 18.5s – 20.7s | 均衡质量，适合深度长帖 |
| `agy-neon-high` | `gemini-4-neon-high` | ~27.3s | 深度推理，复杂观点拆解 |
| `codex-cli` | 本机 Codex CLI（low reasoning） | ~20s – 40s | 免 Key 稳定热备 |
| `claude-cli` | 本机 Claude Code CLI | 视网络情况 | 免 Key 深度写作，异常自动快速降级 |
| `custom-api` | DeepSeek / OpenAI / 本地 Ollama | 3s – 10s | 通用 OpenAI 兼容协议 |
| `builtin` | 本地规则兜底引擎 | **< 10ms** | 离线可用，零依赖兜底 |

---

## 🧬 RSI（递归自我改进）闭环与 CLI

每次你在侧边栏点击 **复制 / 填入 / 记入今日互动 / 👍 / 👎**，系统都会在本地 `data/replies/telemetry.jsonl` 静默记录偏好与改写 Diff：

- **实时防漂移**：例如实测中发现最近 12 条采纳回复有 **7/12（58%）** 复读了 `😂`，系统会自动注入动态降温提醒，并在精选样本池中强制把 `😂` 样本上限锁在 `≤ 2` 条。
- **棘轮门禁（Ratchet Gate）**：点击插件右上角 `🧬 立即进化一轮`（或命令行运行 `npm run reply:rsi`），系统会用 5 题代表性基准测试集对比「原规则书 vs 候选规则书」，**只有综合分不退步且无回归才晋升**，否则自动拦截并保持原规则书不变。
- **随时自定义人设与规则**：直接编辑 `rules/persona.md` 与 `rules/reply_humanizer_zh.md` 即可实时生效（无需重启服务）。
- **🥊 持续去 AI 红蓝对抗（Adversarial De-AI RSI）**：采用跨模型盲审架构（`agy-helium` 生成 vs `agy-neon` 红队盲审，避免模型自判偏差）+ 跨帖 2–4 字中文口癖 n-gram 扫描 + 严格棘轮门禁，持续揪出并清零隐藏的二次/三次 AI 味；支持侧边栏一键跑一轮或通过 `npm run deai:schedule` 开启每日 22:30 静默自检（新增真实回复不足 5 条自动跳过）。

### 常用命令

```bash
npm start                # 启动本地服务 (http://127.0.0.1:4310)
npm test                 # 运行完整单元测试与 HTTP 集成测试
npm run reply:status     # 查看当前 RSI 统计指标与漂移诊断
npm run reply:eval       # 运行 5 题离线基准评测
npm run reply:rsi        # 执行一轮带棘轮门禁的 RSI 自我进化
npm run reply:rollback   # 一键回滚规则书至上一个备份快照
npm run deai:status      # 查看去 AI 红蓝对抗历史评分与抓出的跨帖口癖
npm run deai:rsi         # 运行 2 轮跨模型去 AI 红蓝对抗（Helium vs Neon）
npm run deai:rollback    # 一键回滚去 AI 对抗规则快照
npm run deai:schedule    # （可选）注册 macOS 每日 22:30 定时对抗（<5条新回复自动跳过）
npm run install:macos    # 安装 macOS LaunchAgent 后台常驻服务
```

---

## 致谢与灵感来源

中文评论去 AI 味规则书吸收并提炼了以下优秀开源项目的核心方法论：
- [KKKKhazix/human-writing](https://github.com/KKKKhazix/human-writing)（`forum-prose` 与精简反 AI 腔指南）
- [op7418/Humanizer-zh](https://github.com/op7418/Humanizer-zh)（中文去 AI 味系统性清单）
- [piupiuyao/X-ops-skill](https://github.com/piupiuyao/X-ops-skill)（X 评论区高互动模板与截图测试法）

---

## 作者与交流

本项目由 **HushAI（[@Jinshen0716](https://x.com/Jinshen0716)）** 在「X · 90 天手搓公开实验」Day 11 开源发布。

如果这个小工具帮你在 X 评论区省下了时间、拿到了更多真实互动，欢迎点个 **Star ⭐** 支持，也欢迎来 X 找 [@Jinshen0716](https://x.com/Jinshen0716) 交流你的折腾心得！
