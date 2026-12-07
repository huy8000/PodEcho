<p align="center">
  <img src="src-tauri/icons/icon.png" width="88" height="88" alt="PodEcho Icon" />
</p>

<h1 align="center">PodEcho</h1>

<p align="center">
  A lightweight desktop Kubernetes log viewer built for everyday troubleshooting and local debugging
</p>

<p align="center">
  <a href="README.md">简体中文</a> · English
</p>

---

Built with **Rust Core (`podecho-core`) + Tauri v2 + React 19**, PodEcho focuses on the core workflow developers and operators use every day:

**Pick a cluster & namespace → Jump to a service or Pod → Inspect & filter live logs → Verify events & running image digests → Forward a port or safely restart.**

No cluster-side agent required, and no local Docker / OrbStack dependency.

## Key Features

### 1. Independently Managed Clusters & Groups
- **Isolated Configuration**: Imported clusters are stored as standalone kubeconfig files inside PodEcho's managed directory (with `0600` permissions on Unix), without modifying your system `~/.kube/config`.
- **Flexible Onboarding**: Import from your system kubeconfig, load a local file, paste raw YAML, or enter API Server, Bearer Token, or client certificates manually.
- **Groups & Connection Testing**: Organize clusters with color-coded groups, search/filter on the home screen, test connectivity and latency inline before saving, and optionally auto-open the last connected cluster on launch.

### 2. Service Overview & Multi-Tab Workbench
- **Workload-Centric View**: Inspect `Deployment`, `StatefulSet`, `Job`, and standalone `Pod` resources with instant filtering by name, image, or health issues.
- **Graceful RBAC Degradation**: Restricted permissions on listing namespaces or ReplicaSets fall back cleanly without blocking log streaming, with support for manually adding known namespaces.
- **Fast Navigation**: Global `⌘K` quick finder, `⌘B` collapsible sidebar, pinned targets, and multi-session tabs for side-by-side filter comparison.

### 3. Real-Time Log Streaming & Structured Analysis
- **50,000-Line Ring Buffer + Virtualized List**: Backed by a Rust in-memory ring buffer with merged multi-pod / multi-container streaming and toggleable line wrapping.
- **Structured JSON Parsing & Inspector Drawer**: Automatically detects JSON log lines to surface level badges and primary messages. Click any JSON row to inspect nested fields in a side drawer, with one-click **exact field match**, **exclude value**, or copy.
- **Noise Reduction & Diagnostics**:
  - Quick severity filters (`All` / `WARN+` / `ERROR`), keyword search & highlighting (`⌘F` / `⌘G` / `⇧⌘G`), and per-workload persisted noise exclusion terms (e.g. `/healthz`, `/metrics`).
  - **Same-Pod, Same-Container Context (`±20` lines)**: Inspect 20 raw lines before and after any error line strictly within the same Pod instance and container, even while filters are active.
  - **Cross-Screen Copy**: Range selection (`Shift`-click, line-gutter drag, `⌘A`) is backed by stable Rust line IDs and respects active filters when copying.
  - Supports `--previous` logs for restarted or crashed containers.

### 4. Lightweight Operations & Local Debugging
- **Local Port Forwarding**: Binds strictly to `127.0.0.1` for `Deployment`, `Service`, or `Pod` targets with remembered rules. Automatically re-selects healthy Pods on `Deployment`/`Service` disconnects, explicitly reports missing named `Pod` targets, and cleans up all child processes on exit.
- **Read-Only Runtime Config & Events**: Displays per-replica actual running `imageID` digests, ports, probes, resource requests/limits, and environment variable keys/sources (**never displaying secret values**), alongside filtered Kubernetes events.
- **Unified Restart & Rollout Tracking**: Supports both rolling restart and direct Pod restart. Deployment rollouts bind directly to the `generation` returned by the restart patch, detect superseded rollouts, and automatically attach newly created Pods to your active log stream.

### 5. Native Desktop Experience
- **Bilingual UI & Themes**: Supports Simplified Chinese and English, with Light, Dark, and System appearance modes.
- **Customizable Log Canvas**: Independently configure log canvas theme (Follow App / Dark Terminal / Light Paper), monospace font, font size, line height, line numbers, and timestamps.

## Installation & Prerequisites

### Prerequisites
- [`kubectl`](https://kubernetes.io/docs/tasks/tools/) installed locally and available in `PATH` (or configured via a custom path in **Settings → General**).

### Install from Releases
Download the latest build from [GitHub Releases](https://github.com/huy8000/PodEcho/releases).

> **macOS Note**: Release `.app` bundles are currently unsigned/unnotarized. If macOS reports the app as damaged or from an unidentified developer on first launch, run:
> ```bash
> xattr -cr /Applications/PodEcho.app
> ```

## Local Development & Building

### Requirements
- Node.js 20+ & npm
- Rust Toolchain (stable)
- Tauri v2 system prerequisites (see the [Tauri documentation](https://v2.tauri.app/start/prerequisites/))

### Commands

```bash
# Install frontend dependencies
npm install

# Run in development mode
npm run tauri dev

# Type-check and build frontend assets
npm run build

# Run Rust workspace unit tests
cargo test --workspace

# Build macOS .app bundle
npx tauri build --bundles app
```

Build artifacts are generated under `target/release/bundle/`.

## Project Structure

```text
PodEcho/
├── crates/podecho-core/   # Rust core: environment detection, kubectl runner, log ring buffer/parser/filter, rollout tracker, port-forward
├── src-tauri/             # Tauri v2 shell: IPC commands, native menu, managed kubeconfigs & preferences persistence
└── src/                   # React 19 + TypeScript + Tailwind CSS v4 frontend & Zustand stores
```

## Security & Privacy
- **Local-First, Read-Only by Default**: No cluster-side components are installed; writes occur only when you explicitly save cluster configs, start port-forwards, or confirm a restart.
- **Credential & Secret Hygiene**: Managed kubeconfigs are written atomically via temporary files with `0600` permissions. The runtime config tab shows only environment variable names and sources, never their values.
- **In-Memory Logs**: Live logs stay in a bounded in-memory ring buffer and are never written to disk or uploaded.
