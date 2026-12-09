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

PodEcho focuses on the core workflow developers and operators use every day:

**Pick a cluster & namespace → Jump to a service or Pod → Inspect & filter live logs → Verify events & running image versions → Forward a port or safely restart.**

No cluster-side components required, and no local Docker or container runtime dependency.

## Key Features

### Multi-Cluster & Group Management
- **Isolated Configurations**: Import from your system config, load a local file, paste YAML, or enter connection details manually without modifying your existing `~/.kube/config`.
- **Groups & Connectivity Check**: Organize clusters with color-coded groups, test connections before saving, and optionally auto-open the last connected cluster on launch.

### Service Overview & Fast Switching
- **Workload-Centric View**: Browse `Deployment`, `StatefulSet`, `Job`, and standalone `Pod` resources, with instant filtering by name, image, or issues.
- **Keyboard-Friendly Navigation**: Jump anywhere with `⌘K`, toggle the sidebar with `⌘B`, pin frequently used services, and open multiple tabs side by side.

### Live Logs & Structured Inspection
- **Merged Multi-Replica Streaming**: Follow logs across multiple Pods or a single container in real time, with toggleable line wrapping.
- **Smart JSON Log Parsing**: Automatically highlights log levels and main messages from JSON logs; click any entry to inspect nested fields and filter or exclude by field value.
- **Noise Reduction & Diagnostics**:
  - Filter by severity (`All` / `WARN+` / `ERROR`), keyword search, and per-service excluded terms.
  - **Same-Pod Context Window**: Jump from any filtered error to view the 20 raw lines before and after it within the exact same Pod and container.
  - Select and copy across long log ranges, or inspect logs from a container's previous run after a crash.

### Port Forwarding & Lightweight Operations
- **Local Port Forwarding**: Forward any service or Pod port to `127.0.0.1` with saved rules and automatic reconnection.
- **Events, Status & Image Verification**: Inspect Kubernetes events alongside per-replica running image versions, ports, probes, and resource limits.
- **Safe Restarts**: Trigger rolling restarts or direct Pod restarts with live rollout progress and automatic log attachment for newly created Pods.

### Personalized Experience
- Built-in English and Simplified Chinese interfaces with Light, Dark, and System appearance modes.
- Customize log canvas colors, font, font size, line height, line numbers, and timestamps.

## Installation & Usage

### Download
Choose a package under Assets in the [latest GitHub release](https://github.com/huy8000/PodEcho/releases/latest).

| Platform | Download | Install |
| --- | --- | --- |
| macOS · Apple silicon | `*_aarch64.dmg` | Open the disk image and drag PodEcho to Applications |
| macOS · Intel | `*_x64.dmg` | Open the disk image and drag PodEcho to Applications |
| Windows · x64 | `*-setup.exe` | Open the installer and follow the prompts. A `.msi` is available for Windows Installer |
| Linux · x64 | `.AppImage`, `.deb`, or `.rpm` | Make the AppImage executable and run it, use `.deb` on Debian or Ubuntu, or use `.rpm` on RPM-based distributions such as Fedora |

> **macOS First-Launch Note**: Releases are not notarized with an Apple Developer certificate yet. If macOS reports the app as damaged or from an unidentified developer, run:
> ```bash
> xattr -cr /Applications/PodEcho.app
> ```

Open PodEcho and import a kubeconfig to connect. PodEcho connects directly without `kubectl`. If your kubeconfig uses an `exec` credential plugin, install the authentication tool required by your cluster.

## Privacy & Security
- **Runs Locally**: All cluster connections are made directly from your machine; no configs or logs are ever uploaded.
- **Config Isolation**: Managed cluster profiles are stored separately without altering your system kubeconfig.
- **Secret Protection**: The runtime info view displays only environment variable names and sources, never their values.

## License

Licensed under the [Apache License 2.0](LICENSE).
