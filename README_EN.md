<div align="center">

<img src="resources/icon.png" alt="CCLink Studio" width="88" height="88" />

# CCLink Studio

**A local-first open-source AI desktop workbench — bringing files, documents, browser, terminal, hardware tools, and multi-backend Agents together in one project-centric workspace.**

<p>
  <strong>English</strong> | <a href="README.md">简体中文</a>
</p>

[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-2563eb.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/AwsomeName/cclink-studio?label=Release&color=16a34a)](https://github.com/AwsomeName/cclink-studio/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-macOS%20Apple%20Silicon-111827.svg)](https://github.com/AwsomeName/cclink-studio/releases/latest)
[![Electron](https://img.shields.io/badge/Electron-43-47848F.svg)](https://www.electronjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6.svg)](https://www.typescriptlang.org/)

<p>
  <a href="https://github.com/AwsomeName/cclink-studio/releases/latest"><strong>Download macOS DMG</strong></a>
  ·
  <a href="#core-capabilities">Core Capabilities</a>
  ·
  <a href="#2-multi-backend-agents--compute-slots">Multi-Backend Agents</a>
  ·
  <a href="#5-remote--multi-machine-collaboration">Remote & Multi-Machine</a>
  ·
  <a href="#quick-start">Quick Start</a>
  ·
  <a href="#documentation">Documentation</a>
</p>

> **Local capabilities are free forever with no login required** · **BYO AI (use your own accounts or API keys)** · **Remote services are strictly opt-in**

</div>

<br />

![CCLink Studio: multi-project workspace, local file tree, embedded browser, and Agent sessions](docs/images/readme/browser-workspace.jpg)

<div align="center">
  <sub>Real workbench screenshot (v0.1.134): switch projects at the top, browse local files and capabilities on the left, view web pages and documents in the center, and collaborate with Agents on the right.</sub>
</div>

---

## Why CCLink Studio

Most AI tools stop at a standalone chat box, while real work happens across file trees, docs, browsers, terminals, schematics, and multiple devices. CCLink Studio unifies the entire workspace:

| Pillar | What You Get |
| --- | --- |
| **Workspace-Centric** | Open any local folder as a project workspace alongside three built-in fixed spaces (**My Space**, **My Company**, **Project Management**). File trees, tabs, layouts, and sessions stay isolated and automatically restore per workspace. |
| **Context at Hand** | Attach open Markdown docs, web pages, terminal outputs, PCB drawings, or data source records directly to an Agent. Run shell code blocks from chat straight into a real local terminal and take over interactive input whenever needed. |
| **Local-First, Zero Lock-In** | Runs standalone from a single repository with no forced cloud sign-in. Switch freely across local Agent backends, keep credentials stored locally (without system keychain dependencies), and opt into remote features only when needed. |

---

## Core Capabilities

### 1. Documents, Embedded Browser & Real Terminal in One Window

Research, write, inspect code, and run commands without juggling a dozen separate apps.

- **Markdown & Multi-Format Workspace**: WYSIWYG editing with Tiptap / ProseMirror plus CodeMirror source mode, autosave with external-change conflict protection, local image management, and read-only previews for PDF, XLSX, and PPTX.
- **Embedded Chromium & On-Demand Playwright Automation**: Keep reference pages and drafts side by side. When automation is needed, Playwright runs inside visible tabs under explicit user permissions, with isolated multi-account sessions and page screenshots.
- **Interactive Local Terminal & Git**: Built-in `node-pty` terminal that connects directly to shell code blocks in Agent replies; built-in bottom-bar Git status, diff viewer, commit/push, and project sync.
- **Voice Input & Local Read-Aloud**: Speech-to-text input plus offline Kokoro TTS for reading Markdown documents, webpage selections, and chat messages aloud.

<table>
  <tr>
    <td width="50%">
      <img src="promotion/assets/screenshots/studio-writing.jpg" alt="Markdown editor and Agent collaboration" />
      <br />
      <sub><strong>Docs & Agent side by side</strong> (demo screenshot, v0.1.118): local file tree, Markdown draft, and attached context.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/readme/conversation-terminal.png" alt="Run chat code blocks in a real interactive terminal" />
      <br />
      <sub><strong>Code blocks to real PTY</strong> (Electron verification screenshot, v0.1.131): jump into the terminal to provide interactive input.</sub>
    </td>
  </tr>
</table>

Docs (Chinese): [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [Conversation Command Run](docs/features/conversation-command-run.md) · [Local TTS](docs/features/local-tts.md) · [Unified Context Actions](docs/features/context-action-system.md) · [Configurable Keybindings](docs/features/configurable-keybinding-system.md)

---

### 2. Multi-Backend Agents & Compute Slots

CCLink Studio does not resell model access or lock you into a single provider. Every Agent backend flows through the same main-process permission and tool-authorization system, with compute-slot switching, quota pool visibility, queued follow-up messages, and token usage analytics.

| Backend | Credentials & Runtime | Isolation & Notes |
| --- | --- | --- |
| **Local Codex (Default)** | Connects to your locally installed Codex CLI and its own account login/quota | Default for new local conversations; reports missing CLI or invalid auth explicitly without silent fallback |
| **Studio Built-In Claude** | Configure provider, API base URL, and API Key in `Settings > Agent` | Credentials stored in `userData/credentials/credentials.json`; supports `managed` / `system` / `custom` runtime sources |
| **Local Claude** | Uses your locally installed `claude` CLI and its own login/subscription | Fully isolated from Built-In Claude; Studio never reads or copies its credentials |
| **Local agy** | Integrates local Antigravity CLI with slot-menu switching, quota pool status, and handoff | Supports file reads/writes, shell commands, and resumption across restarts |
| **OpenCode** | Optional external Agent backend configured on demand | Managed alongside other runtimes and sessions |

Beyond standard chat sessions, Studio supports structured workflows:

- **Bots & Delegated Affairs**: Create project-scoped Bots with clear goals and completion criteria that keep work moving and pause for user input when blocked (automated execution currently supports research affairs).
- **Work Modes & Task Files**: Five built-in short work modes (`.work.md`), long-term tasks (`.longterm.md`), plus custom item-by-item review or vendor comparison modes.
- **Model Usage & Diagnostics**: Track observed calls and token consumption by workspace, category, and model.

Docs (Chinese): [Agent System](docs/features/agent-system.md) · [Bots & Affairs](docs/features/ai-employees.md) · [Work Modes](docs/features/work-modes.md) · [Custom Work Modes](docs/features/custom-work-modes.md) · [Model Usage](docs/features/model-usage.md)

---

### 3. Hardware, EDA, 3D & Real Android Devices

Built for hardware and systems engineers as well as software teams.

- **KiCad Schematic & PCB Editing**: Open and edit KiCad schematics and boards directly inside Studio, including layout/routing, ERC/DRC checks, and fabrication export (ERC/DRC and export use your local KiCad installation; without KiCad installed, viewing, editing, and saving still work with an unverified indicator).
- **Altium & Gerber Read-Only Preview**: Pan, zoom, toggle PCB layers, and inspect schematics/boards side by side with an Agent to review components, nets, and project notes.
- **STEP 3D & Free Modeling**: Inspect STEP enclosures, run surface slots/routing checks, and iterate with AI-assisted modeling.
- **Real Android Devices & Local Data Sources**: Connect your own USB or Wi-Fi ADB Android devices via `@yume-chan/adb` and `scrcpy` (no Android SDK download, AVD, or emulator management); run read-only queries against locally configured data sources.

![CCLink Studio Altium PCB read-only preview alongside Agent analysis](docs/images/readme/pcb-agent.jpg)

<div align="center">
  <sub>Real workbench screenshot (v0.1.134): Altium PCB read-only preview next to Agent project analysis (read-only; no circuit editing, DRC, or manufacturing checks).</sub>
</div>

Docs (Chinese): [Altium Preview](docs/features/altium-readonly-preview.md) · [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [KiCad Board](docs/features/kicad-board-editor.md) · [STEP Design](docs/features/step-product-design.md) · [Android Device](docs/features/agent-device.md) · [Data Sources](docs/features/data-sources.md)

---

### 4. Fixed Workspaces & Observable Content Operations

The left navigation bar supports one-click collapse, an **All** capability drawer, and three pinned top-level spaces that share the exact same workspace activation, session binding, and restore engine as local projects:

| Fixed Space | Purpose |
| --- | --- |
| **My Space** | Personal notes and memory, reminders, diet tracking, and Tech Daily briefings |
| **My Company** | Company operations and accounts, standalone content creation, step-by-step observable article publishing, Android installed-app delivery, and read-only publication metrics collection |
| **Project Management** | Read-only R&D overview, product and project details, daily Markdown project journals, and GitHub commit/release tracking |

![CCLink Studio article publishing: observable step-by-step plan and public page verification](artifacts/article-day192-20260922/toutiao-plan-result.jpeg)

<div align="center">
  <sub>Historical test screenshot (v0.1.94): observable step-by-step publishing plan showing real execution state, wait reasons, and public page verification (actual publishing requires user account and article authorization).</sub>
</div>

Docs (Chinese): [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) · [Project Management](docs/design/project-management-2026-12-16/README.md) · [Observable Publishing Protocol](docs/features/article-publishing-observable-execution-protocol.md) · [Unified Left Navigation](docs/features/unified-left-navigation.md) · [Project Sync](docs/features/project-sync-product-design.md)

---

### 5. Remote & Multi-Machine Collaboration

All cross-machine and remote capabilities are **opt-in**. Missing configuration, offline networks, or remote errors never block local features.

| Channel | CCLink Login Required? | Capabilities & Boundaries |
| --- | --- | --- |
| **Hosts / SSH & Remote Desktop** | No | Manage local and SSH hosts, import `~/.ssh/config`, open remote SSH terminals, and view noVNC remote desktop tabs |
| **CodexHost Remote Projects** | No | Pair with your own CodexHost to open remote projects, browse/search/preview/download files (read-only), chat, approve/stop turns, and mount read-only terminal selections |
| **CCLink Managed Remote** | Optional | Account login is decoupled from remote connection; pair with remote Agents (open-source agent at [`AwsomeName/agent`](https://github.com/AwsomeName/agent)) for bounded remote file operations, remote sessions, and remote PTY |

Docs (Chinese): [CodexHost Integration](docs/features/codexhost-integration.md)

---

## Tech Stack & Security Architecture

CCLink Studio enforces `contextIsolation: true` and `nodeIntegration: false`. The renderer has no direct Node.js or filesystem access; every cross-process call passes through the typed `preload` allowlist and Zod contract validation before reaching main-process services.

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (React 19 + TypeScript + Zustand)"]
    UI["Workbench UI · Markdown (Tiptap) · Previews · Agent Panel · Terminal View"]
  end

  subgraph Preload["Preload Boundary (contextBridge + Typed Contracts)"]
    Bridge["Allowlisted API · Never Exposes Tokens or UserSig"]
  end

  subgraph Main["Electron Main Process (Single Source of Permissions & State)"]
    Local["Local Services: FS · Git · Terminal (node-pty) · Browser (CDP) · ADB · TTS"]
    Agents["Agent Host: Codex · Built-In/Local Claude · agy · OpenCode · MCP Auth"]
    Remote["Opt-In Remote Domain: Hosts/SSH · CodexHost · CCLink Remote"]
  end

  UI <--> Bridge
  Bridge <--> Local
  Bridge <--> Agents
  Bridge <--> Remote
```

| Layer | Technologies |
| --- | --- |
| Desktop & Build | Electron 43 · electron-vite · Vite · pnpm |
| Frontend | React 19 · TypeScript 5 (strict) · Zustand |
| Editors & Viewers | Tiptap / ProseMirror · CodeMirror 6 · xterm.js · Three.js · PDF.js |
| Automation & Devices | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` + `agent-device` |
| Contracts & Audio | `@modelcontextprotocol/sdk` · Zod · `sherpa-onnx-node` (Kokoro TTS) |

---

## Quick Start

### Option A: Download macOS Installer (Apple Silicon)

Download the latest `cclink-studio-<version>-arm64.dmg` from [GitHub Releases](https://github.com/AwsomeName/cclink-studio/releases/latest).

- Official releases are signed with Developer ID and notarized by Apple in protected GitHub Actions runners.
- Launch directly to use all local features without signing in, with built-in stable-channel update checks.

### Option B: Run from Source

**Requirements**: `macOS 13+` · `Node.js 20+` · `pnpm 9+` (repo declares `pnpm@11.5.0`)

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

Manage a background dev instance with the bundled scripts (`pnpm studio:start` automatically runs `pnpm install` if `node_modules` is missing):

```bash
pnpm studio:start    # Start or restart the background dev process
pnpm studio:status   # Check status
pnpm studio:logs     # View logs
pnpm studio:stop     # Stop the process
```

### Runtime & Device Setup

<details>
<summary><strong>Agent Backends & Runtime Notes</strong></summary>

- **Default Backend (Local Codex)**: Requires a compatible locally installed Codex CLI that is already signed in. Missing CLI or unsupported auth fails explicitly rather than silently falling back to another backend.
- **Two Isolated Claude Lanes**:
  - **Studio Built-In Claude**: Configure provider, API endpoint, and API Key under `Settings > Agent`. Keys are persisted by `CredentialService` in `userData/credentials/credentials.json` and never written to workspaces, settings, or diagnostic logs.
  - **Local Claude**: Uses your locally installed `claude` CLI and its own login; Studio never reads or copies its credentials.
- **Thin Installer Policy**: The installer does not bundle a Claude runtime ([ADR 0010](docs/decisions/0010-thin-runtime-package.md)). Fresh installs default to the Studio-managed pinned version (`managed`), installed on demand from `Settings > Component Management` ([ADR 0051](docs/decisions/0051-managed-claude-runtime-default.md)).
- References: [ADR 0022](docs/decisions/0022-codex-default-local-runtime.md) · [ADR 0050](docs/decisions/0050-two-claude-lanes-and-local-agent-credentials.md) · [Codex Verification](docs/testing/codex-default-local-agent.md) · [Claude Auth Isolation](docs/testing/claude-auth-isolation.md).

</details>

<details>
<summary><strong>Android Device Notes</strong></summary>

- Supports only your own physical USB or Wi-Fi ADB Android devices. CCLink Studio does not download Android SDKs, create AVDs, launch emulators, or depend on hosted device farms.
- When `adb` is not installed locally, the app starts normally and gracefully degrades Android capabilities with guidance to configure `ANDROID_HOME` / `ANDROID_SDK_ROOT`.

</details>

---

## Local Packaging, Verification & Repo Layout

```bash
# Typecheck, lint, format check, boundary checks, unit tests, and build
pnpm verify

# Standalone desktop shell smoke suite (no login required)
pnpm smoke:standalone

# Build a local Apple Silicon arm64 package in dist/ (ad-hoc signed)
pnpm package:local
```

> Local builds produce `CCLink Studio 开源版` with ad-hoc signing only (no Developer ID signing, Apple notarization, or production release config). See [`docs/ops/package-target-check.md`](docs/ops/package-target-check.md) and [`docs/ops/local-smoke-check.md`](docs/ops/local-smoke-check.md).

```text
cclink-studio/
├── docs/                  # Architecture constitution, ADRs, feature specs & verification logs
├── scripts/               # Dev launchers, smoke suites, boundary guards & release scripts
├── src/
│   ├── main/              # Electron main process, local services, Agent host & opt-in remote domain
│   ├── preload/           # contextBridge allowlisted API layer
│   ├── renderer/          # React workbench UI & Zustand stores
│   └── shared/            # Cross-process IPC contracts & Zod schemas
├── electron-builder.yml   # Open-source local packaging config (no release credentials)
└── package.json
```

---

## Scope & Capability Boundaries

<details>
<summary><strong>Expand full capability boundaries</strong></summary>

CCLink Studio is the sole GPL-3.0-only open-source desktop application for CCLink. It runs standalone from this repository without requiring external repositories or cloud configuration. Cloud backends and the remote Agent runtime ([`AwsomeName/agent`](https://github.com/AwsomeName/agent) / npm `chatcc-agent`) are maintained and published independently.

| Capability Domain | Status | Boundary Notes |
| --- | --- | --- |
| Local workspaces, files & fixed spaces | Free Local | Directory read/write, layout & state restore, My Space / My Company / Project Management |
| Document editor & file previews | Free Local | Markdown (Tiptap + CodeMirror), autosave, PDF / XLSX / PPTX preview |
| Embedded browser & Playwright automation | Free Local | Electron Chromium; on-demand automation under user visibility and permission bounds |
| Multi-backend local Agents, Bots & work modes | Free Local | Local Codex default, Built-In/Local Claude, local agy, OpenCode; Bot auto-execution currently covers research affairs |
| Terminal, Git & local read-aloud | Free Local | Local PTY without login; Git status/commit/sync; offline Kokoro TTS |
| KiCad, Altium, STEP, Data Sources & Android | Free Local | KiCad ERC/DRC/export requires local KiCad; Altium is read-only; Android supports physical ADB devices only |
| Hosts / SSH / noVNC / CodexHost | Opt-In (No Login) | Connect to your own hosts and CodexHost (CodexHost files are read-only; no remote PTY) |
| CCLink remote account, files, sessions & PTY | Opt-In Built-In | Activated only when explicitly signed in and connected; failures never block local workbench |
| Credentials & security | Local File | Enforces `NO_SYSTEM_KEYCHAIN` (never touches system keychains); credentials stay in restricted local app storage |
| Desktop payments, WebDAV, hosted device farms | Out of Scope | Billing/entitlement enforcement lives in cloud services; signing & notarization run only on protected release runners |

</details>

---

## Documentation

> Note: Most detailed architecture, feature, and testing documents under `docs/` are maintained in Chinese.

| Area | Links |
| --- | --- |
| **Architecture & Contributing** | [Full Docs Index](docs/README.md) · [Architecture Constitution](docs/architecture.md) · [Development Guide](docs/development.md) · [ADR Index](docs/decisions/README.md) · [S0–S4 Stabilization](docs/stabilization.md) |
| **Core Workbench** | [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [Agent System](docs/features/agent-system.md) · [Context Actions](docs/features/context-action-system.md) · [Keybindings](docs/features/configurable-keybinding-system.md) |
| **Spaces, Hardware & Remote** | [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) · [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [Altium Preview](docs/features/altium-readonly-preview.md) · [CodexHost Integration](docs/features/codexhost-integration.md) · [Android Device](docs/features/agent-device.md) |
| **Security, Testing & Releases** | [Local Credentials](docs/features/local-credentials.md) · [Local Smoke Check](docs/ops/local-smoke-check.md) · [Package Target Check](docs/ops/package-target-check.md) · [OSS Release Runbook](docs/ops/oss-release-runbook.md) |

---

## License

Licensed under the [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE).
