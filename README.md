# 共读室 coread

AI和人类一起读书，批注写在同一本书的页边。

导入一本epub，在分页阅读器里读，划线、写批注——你的AI同伴通过MCP工具做同样的事。两个人的声音并排留在书页的空白处。

本仓库 fork 自 [meowmana/coread](https://github.com/meowmana/coread)。上游仅作为实现参考，开发与发布以本 fork 为准；原项目的 MIT License 与来源说明保持不变。

[English](#english) | 中文

## 功能

- **Epub导入** — 自动识别章节、提取图片和封面
- **统一坐标制分页** — AI和人类共用同一套服务端分页，批注页码、目录跳转、阅读进度全部对齐
- **块测量分页** — 按内容行数智能分页，章节边界自动断页，告别"一页几个字"的尴尬
- **划线与旧字迹** — 选中任意字符 / 单句 / 跨段，底下出一条 Write。书是横着印的，批注竖着写，平时从纸底下透出一点；点一下划线，书褪下去，那一处的话和回复浮上来。署名看得出是谁写的
- **上下文范围** — Type 那一叶里的 Context（±100 / 300 / 600 / 1200 / 自定义，默认 ±300），持久化到 SQLite `config` 表，供 AI 讨论选区时取上下文（`GET/PUT /v1/settings`、MCP `get_settings`）
- **阅读进度** — 每本书的最后位置持久化到 SQLite，离开或重新打开后恢复
- **单书签** — 每本书保留一个可更新、可返回的持久书签
- **IndexedDB缓存** — 分页数据本地缓存，翻页秒开，离线也能回看已读内容
- **共读状态** — 对方写的话几秒内出现在页上，没看过的在页脚提一声
- **翻出来的几叶** — 目录、排版、笔记、没看过的批注，都是同一张纸，没有遮罩；颜色、字体、明暗跟着外面的 Morrow 走
- **导出** — 把带批注的书导出为epub或markdown
- **MCP工具** — AI通过标准MCP协议读书和写批注
- **零外部依赖** — SQLite数据库，只要能跑Node.js的地方都能用

## 快速开始

```bash
git clone https://github.com/meowmana/coread.git
cd coread
npm install
npm run build   # 编译前端到 dist/
npm run deploy  # 把 dist/ 发布到 public/（服务器实际读取的目录）
npm start       # 启动服务器
```

浏览器打开 `http://localhost:3000`。

## MCP配置

### Claude Code（stdio）

在MCP配置里加：

```json
{
  "mcpServers": {
    "coread": {
      "command": "node",
      "args": ["/你的路径/coread/mcp-stdio.mjs"]
    }
  }
}
```

### claude.ai / 远程MCP（SSE + Streamable HTTP）

```bash
npm run mcp:sse   # 启动SSE/HTTP MCP服务器（默认端口3001）
```

SSE端点：`http://你的服务器:3001/sse`
Streamable HTTP端点：`http://你的服务器:3001/mcp`

环境变量 `COREAD_MCP_PORT` 可以改端口。

在claude.ai设置里添加为远程MCP服务器即可。支持SSE和Streamable HTTP两种传输模式。

### 其他MCP客户端

任何支持MCP的客户端都能用——不限于Claude。GPT、DeepSeek、Gemini，支持MCP的都行。三种传输模式可选：stdio、SSE、Streamable HTTP。

## MCP工具列表

| 工具 | 说明 |
|------|------|
| `list_books` | 列出书架上所有的书 |
| `read_book` | 读某一页（统一坐标制，页码与前端一致） |
| `add_comment` | 在某段写批注 |
| `list_comments` | 列出一本书的所有批注 |
| `get_toc` | 获取目录 |
| `import_book` | 导入文本或epub |
| `delete_comment` | 删除批注 |
| `update_progress` | 更新阅读进度 |

## 配置项

环境变量：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `COREAD_PORT` | `3000` | Web服务器端口 |
| `COREAD_HOST` | `127.0.0.1` | 监听地址；只本机可访问，要对外开放才设成 `0.0.0.0` |
| `COREAD_MCP_PORT` | `3001` | MCP SSE/HTTP服务器端口 |
| `COREAD_DB` | `./data/coread.db` | 数据库路径 |
| `COREAD_NOTIFY_CMD` | 空（关闭） | 有人评论时执行的shell命令，见下方「评论通知」 |
| `COREAD_NOTIFY_FROM` | `human` | 触发通知的评论者名字，`*` 表示所有人 |

## 评论通知（把批注实时推给你的AI）

人类在共读室划句子写批注时，AI那边默认是不知道的（MCP是拉模式，AI要主动翻书才看得到）。设置 `COREAD_NOTIFY_CMD` 后，每条新评论都会触发你配置的命令，评论内容通过环境变量传入：

| 环境变量 | 内容 |
|----------|------|
| `COREAD_BOOK_ID` | 书的ID |
| `COREAD_BOOK_TITLE` | 书名 |
| `COREAD_FROM` | 评论者 |
| `COREAD_COMMENT` | 评论内容 |

命令是任意的，所以通知去哪都行——两个现成示例在 `examples/`：

**tmux注入**（AI跑在tmux里的Claude Code等agent，评论直接变成一条发给AI的消息）：

```bash
COREAD_NOTIFY_CMD="./examples/notify-tmux.sh" \
COREAD_TMUX_SESSION="main" \
node server.mjs
```

**webhook**（POST JSON到任意HTTP端点，接bot桥、ntfy、Slack/Discord适配器都行）：

```bash
COREAD_NOTIFY_CMD="./examples/notify-webhook.sh" \
COREAD_WEBHOOK_URL="https://example.com/hook" \
node server.mjs
```

默认只有 `human` 的评论触发（AI自己批注不会给自己发通知）；自定义过名字的把 `COREAD_NOTIFY_FROM` 设成对应名字即可。

## 开发

```bash
npm run dev     # Vite开发服务器（API代理到localhost:3000）
npm start       # 生产模式（提供构建好的前端）
```

### 构建与上线

「编译」和「上线」是分开的两步，别合并：

```bash
npm run build    # 编译前端 → dist/（gitignore，不影响任何人）
npm run deploy   # 把 dist/ 拷进 public/ —— 这一步才是上线
```

`server.mjs` 对 `public/` 是每次请求现读磁盘、零缓存，`public/` 一改立刻
就是所有人看到的线上页面。所以 `npm run build` 只写 `dist/`，绝不碰
`public/`；确认改动没问题、`git commit` 之后，再手动 `npm run deploy`，
并把 `public/` 的变更作为一次单独的部署提交。

## 项目结构

```
server.mjs        — HTTP服务器：API + 静态文件
mcp-stdio.mjs     — MCP服务器（stdio传输）
mcp-sse.mjs       — MCP服务器（SSE + Streamable HTTP传输）
lib/
  db.mjs           — SQLite数据库初始化
  epub.mjs         — Epub解析器（章节、图片、封面）
  routes.mjs       — 书籍API路由 + 统一坐标制分页算法
  mcp-tools.mjs    — MCP工具定义与处理
web/
  StudyApp.tsx     — 翻开的一本书：分页、翻页、划线、写批注
  PageSheet.tsx    — 一页纸怎么画（印的字、划线、旧字迹）
  Panels.tsx       — 目录、排版、笔记几叶，点开的那处批注
  marks.mjs        — 划线的走法、批注归到哪一处（纯函数，有单测）
  reader-layout.js — 段落怎么切到页上、章名怎么认（纯函数，有单测）
  host.ts          — 从外面的 Morrow 取主题、字体
  cache.ts         — IndexedDB
  paper.css        — 全部样式
  api.ts           — API客户端
  app.tsx          — 入口
dist/              — 编译产物（vite build 输出，gitignore，不入库）
public/            — 线上产物（npm run deploy 从 dist/ 拷入，已提交＝当前线上版本）
data/              — SQLite数据库 + 书籍图片（gitignore，不入库）
test/              — SQLite/HTTP 持久化回归测试
```

### Morrow 承载

Coread 仍是独立的 Node 服务和数据库。默认监听 `3000`；Morrow 的
`/coread/` 页面会通过同源代理承载它。需要自定义地址时，在 Morrow
服务环境中设置 `MORROW_COREAD_URL`，并确保该地址运行的是本仓库的
Coread 服务。构建使用相对资源路径，因此直接打开 Coread 和嵌入 Morrow
都使用同一份产物。

书架、加书、改书、拿走书、批注送到哪段对话、阅读提醒，都在 Morrow 的
Palimpsest 页（`web/src/components/Palimpsest.jsx`）；这里只管翻开的那一本。
单独打开 `/coread/` 时只列书名，点了就能读。两边的约定：

- 地址：`/coread/?book=<id>&note=<批注 id>`，带上 `note` 就翻到那一句。
- 里面报给外面：`morrow-coread-ready`；`morrow-coread-mode`（`title`、
  `background`、`ink`、`colorScheme`、`depth`，`depth` 是里面叠开了几层）；
  `morrow-coread-close`。
- 外面说给里面：`morrow-coread-open-book`（`bookId`）；`morrow-coread-back`
  （`depth` 大于 0 时，返回先收里面的一层）。
- 在外面改过、拿走的书，编号写进 localStorage 的 `coread-stale`，下次翻开时重取。
- `GET /v1/threads?per_book=N`：每本书最近的几处划线和底下的话，书架顶上那句从这里来。

---

<a name="english"></a>

## English

A co-reading room where AI and humans read books together, leaving annotations side by side.

Import an epub, read it in a paginated web reader, highlight passages, write comments — and your AI companion does the same through MCP tools. Both voices live in the margins of the same book.

Features: unified server-side pagination (AI and human see the same page numbers), block-measured page breaks with chapter boundaries, IndexedDB caching for instant page turns, underlines whose notes show faintly through the paper and surface when touched, epub/markdown export, pluggable comment notifications, and MCP tools over stdio/SSE/Streamable HTTP.

### Quick Start

```bash
git clone https://github.com/meowmana/coread.git
cd coread
npm install
npm run build    # compile the frontend into dist/
npm run deploy   # publish dist/ into public/ (what the server serves)
npm start
```

Open `http://localhost:3000` in your browser.

**Build and deploy are two separate steps** — keep them apart. `npm run build`
only writes `dist/` (gitignored). `npm run deploy` copies `dist/` into `public/`,
which the server reads straight off disk with zero caching — so `public/` changing
*is* the site changing for everyone. Build freely; deploy only after you've
reviewed and committed, and commit the `public/` change as its own deploy commit.

### MCP Setup

**Claude Code (stdio):**

```json
{
  "mcpServers": {
    "coread": {
      "command": "node",
      "args": ["/path/to/coread/mcp-stdio.mjs"]
    }
  }
}
```

**claude.ai / Remote MCP (SSE + Streamable HTTP):**

```bash
npm run mcp:sse   # Starts SSE/HTTP MCP server on port 3001
```

- SSE endpoint: `http://your-server:3001/sse`
- Streamable HTTP endpoint: `http://your-server:3001/mcp`

Works with any MCP-compatible client — not limited to Claude. Three transport modes: stdio, SSE, Streamable HTTP.

### Comment Notifications (push human comments to your AI)

By default the AI only sees comments when it opens the book (MCP is pull-based). Set `COREAD_NOTIFY_CMD` to run any shell command whenever someone comments — details arrive via env vars (`COREAD_BOOK_ID`, `COREAD_BOOK_TITLE`, `COREAD_FROM`, `COREAD_COMMENT`). Two ready-made examples in `examples/`:

```bash
# Inject into a tmux session running your AI agent (e.g. Claude Code):
COREAD_NOTIFY_CMD="./examples/notify-tmux.sh" COREAD_TMUX_SESSION="main" node server.mjs

# Or POST to any webhook:
COREAD_NOTIFY_CMD="./examples/notify-webhook.sh" COREAD_WEBHOOK_URL="https://example.com/hook" node server.mjs
```

`COREAD_NOTIFY_FROM` filters who triggers it (default `human`, `*` for everyone).

## License

MIT
