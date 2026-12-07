<p align="center">
  <img src="src-tauri/icons/icon.png" width="88" height="88" alt="PodEcho Icon" />
</p>

<h1 align="center">PodEcho</h1>

<p align="center">
  面向研发排障与本地联调的轻量级 Kubernetes 桌面日志查看器
</p>

<p align="center">
  简体中文 · <a href="README_EN.md">English</a>
</p>

---

PodEcho 基于 **Rust Core (`podecho-core`) + Tauri v2 + React 19** 构建，专注于日常开发与测试环境排障中最核心的工作流：

**选择集群与命名空间 → 快速定位服务 / Pod → 查看与筛选实时日志 → 核对事件与副本镜像版本 → 发起本地端口转发或安全重启。**

无需在集群侧安装任何 Agent，也不依赖本地 Docker / OrbStack。

## 核心特性

### 1. 独立托管的多集群与分组管理
- **独立配置隔离**：导入的集群以独立 kubeconfig 保存在 PodEcho 托管目录（Unix 下自动设置 `0600` 权限），不会直接修改你的系统 `~/.kube/config`。
- **多种接入方式**：支持一键导入系统 kubeconfig、从本地文件导入、粘贴原始 YAML 或手动填写 API Server / Token / 客户端证书。
- **分组与连接测试**：支持自定义彩色分组、分组筛选与搜索，保存前可内联测试连通性与延迟，并可在设置中开启「启动时自动打开上次连接」。

### 2. 服务概览与多标签工作台
- **按服务聚合视角**：统一展示 `Deployment`、`StatefulSet`、`Job` 及独立 `Pod`，支持按关键字、镜像名或异常状态快速筛选。
- **权限受限优雅降级**：无权列出全量 Namespace 或 ReplicaSet 时自动降级回退，允许手动添加已知 Namespace，不影响核心日志查看。
- **快速跳转与会话复用**：支持 `⌘K` 全局快速查找、`⌘B` 折叠侧栏、星标置顶常用目标，以及多会话标签页与筛选条件对比。

### 3. 实时日志流与结构化分析
- **50,000 行环形缓冲 + 虚拟滚动**：Rust 内存环形缓冲搭配前端虚拟列表，支持多副本 / 多容器合并流式输出，并支持自动换行与单行横滚切换。
- **JSON 结构化解析与详情抽屉**：自动识别 JSON 日志行并提取级别徽标与主消息；点击任意 JSON 行可在右侧抽屉展开嵌套字段，支持**按字段值精确匹配**、**排除此值**或复制。
- **高效降噪与排障工具**：
  - 支持日志级别过滤（`全部` / `WARN+` / `ERROR`）、关键字搜索与高亮（`⌘F` / `⌘G` / `⇧⌘G`）、按服务记忆排除噪音词（如 `/healthz`、`/metrics`）。
  - **同副本同容器上下文（`±20` 行）**：在过滤视图中一键查看报错行在同一个 Pod、同一个容器内的前后 20 行原始日志。
  - **跨屏选区复制**：基于 Rust 稳定行 ID 管理多行/跨屏选区（`Shift` 连选、拖拽行号、`⌘A` 全选），遵循当前过滤条件完整复制。
  - 支持查看异常退出容器的上一次日志（`--previous`）。

### 4. 轻量运维与本地联调
- **本地端口转发（Port-Forward）**：仅绑定 `127.0.0.1`，支持对 `Deployment` / `Service` / `Pod` 一键建立转发并记录常用映射；`Deployment`/`Service` 断线自动重选副本，指定 `Pod` 消失时明确提示而不会静默切换；退出应用时自动回收全部子进程。
- **只读运行信息与事件**：按副本展示实际运行的镜像 `imageID` Digest、端口、探针、资源配额及环境变量键名/来源（**不展示敏感变量值**），以及关联 Kubernetes 事件。
- **统一重启与实时进度跟踪**：支持「滚动重启」与「直接重启」；Deployment 滚动重启会绑定当前 patch 返回的 `generation` 进行精确状态跟踪（支持检测被后续发布取代），并自动将新拉起的 Pod 接入当前日志流。

### 5. 原生桌面体验
- **双语与外观**：内置简体中文 / English 界面，支持浅色、深色及跟随系统外观。
- **日志画布自定义**：支持独立配置日志画布配色（跟随应用 / 深色终端 / 浅色纸张）、等宽字体、字号、行高及行号/时间戳显示。

## 安装与前置条件

### 前置条件
- 本机已安装 [`kubectl`](https://kubernetes.io/docs/tasks/tools/) 并位于 `PATH` 中（也可在「设置 → 通用」中手动指定 `kubectl` 可执行文件路径）。

### 从 Releases 安装
前往 [GitHub Releases](https://github.com/huy8000/PodEcho/releases) 下载对应平台的构建产物。

> **macOS 提示**：当前发布的 `.app` 未经过 Apple Developer 公证签名。首次打开若系统提示「已损坏」或「无法验证开发者」，可在终端执行以下命令后重新打开：
> ```bash
> xattr -cr /Applications/PodEcho.app
> ```

## 本地开发与构建

### 环境要求
- Node.js 20+ & npm
- Rust Toolchain（stable）
- Tauri v2 系统依赖（参考 [Tauri 官方前置要求](https://v2.tauri.app/start/prerequisites/)）

### 常用命令

```bash
# 安装前端依赖
npm install

# 启动开发环境（前端 + Tauri 窗口）
npm run tauri dev

# 前端类型检查与生产构建
npm run build

# 运行 Rust 核心单元测试
cargo test --workspace

# 构建 macOS .app 安装包
npx tauri build --bundles app
```

构建产物位于 `target/release/bundle/` 目录下。

## 项目结构

```text
PodEcho/
├── crates/podecho-core/   # Rust 核心库：环境探测、kubectl 调度、日志环形缓冲/解析/过滤、Rollout 跟踪、Port-Forward
├── src-tauri/             # Tauri v2 壳层：IPC 命令、原生菜单、Managed Kubeconfig 与偏好持久化
└── src/                   # React 19 + TypeScript + Tailwind CSS v4 前端工作台与 Zustand 状态管理
```

## 安全与隐私设计
- **本地只读优先**：除你主动确认的集群配置保存、端口转发与重启操作外，不向集群写入任何组件或数据。
- **敏感信息保护**：托管 kubeconfig 写入前强制使用临时文件 + `0600` 权限，运行信息面板仅展示环境变量键名与引用来源，不读取或展示敏感环境变量值。
- **日志不落盘、不上传**：实时日志仅缓存在本地内存环形缓冲中，默认不落盘、不上传任何遥测数据。
