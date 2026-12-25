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
  <a href="#key-capabilities">Key Capabilities</a>
  ·
  <a href="#architecture--design-trade-offs">Architecture & Trade-Offs</a>
  ·
  <a href="#quick-start">Quick Start</a>
  ·
  <a href="#additional-details">Additional Details</a>
</p>

> **Local capabilities are free forever with no login required** · **BYO AI (use your own accounts or API keys)** · **Remote services are strictly opt-in**

</div>

<br />

![CCLink Studio v0.3.40 interactive workbench tour: file tree, Markdown editor, source tabs, real local terminal, and capability drawer](docs/images/readme/workbench-tour.gif)

<div align="center">
  <sub><strong>Live workbench demo (v0.3.40, isolated sample project)</strong>: browse files, edit Markdown, open source code side by side, run commands in a real local PTY, and open the full capability drawer in one window.</sub>
</div>

---

## Key Capabilities

### 1. Documents, Embedded Browser & Real Terminal Together

Keep research, writing, code review, and terminal commands inside a single project workspace with shared context—no juggling a dozen disconnected windows.

- **Markdown & Multi-Format Workspace**: WYSIWYG editing with Tiptap / ProseMirror plus CodeMirror source view, autosave with external-change conflict protection, local image handling, and read-only previews for PDF, XLSX, and PPTX.
- **Embedded Chromium & On-Demand Playwright Automation**: Keep reference pages and drafts side by side. When automation is needed, Playwright runs inside visible tabs under explicit user permissions, with isolated multi-account sessions and full-resolution page screenshots.
- **Real Interactive Terminal & Git**: Built-in `node-pty` local terminal linked directly to shell code blocks in Agent replies so you can take over interactive input; built-in bottom-bar Git status, diff viewer, commit/push, and project sync.
- **Voice Input & Offline Read-Aloud**: Speech-to-text input plus local Kokoro TTS across Markdown docs, webpage selections, and chat messages.

![CCLink Studio multi-project workspace, embedded browser, and Agent sessions](docs/images/readme/browser-workspace.jpg)

<div align="center">
  <sub>Real workbench (v0.1.134): switch projects at the top, browse local files on the left, read reference web pages in the center, and collaborate with Agents on the right.</sub>
</div>

<br />

<table>
  <tr>
    <td width="50%">
      <img src="promotion/assets/screenshots/studio-writing.jpg" alt="Markdown editor and Agent collaboration" />
      <br />
      <sub><strong>Docs & Agent sharing context</strong> (demo screenshot, v0.1.118): local files, Markdown draft, and queued Agent prompt side by side.</sub>
    </td>
    <td width="50%">
      <img src="docs/images/readme/conversation-terminal.png" alt="Run chat code blocks in a real interactive terminal" />
      <br />
      <sub><strong>Code blocks straight to local PTY</strong> (Electron verification, v0.1.131): jump into the terminal whenever a command waits for input.</sub>
    </td>
  </tr>
</table>

> Docs (Chinese): [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [Conversation Command Run](docs/features/conversation-command-run.md) · [Local TTS](docs/features/local-tts.md) · [Unified Context Actions](docs/features/context-action-system.md) · [Configurable Keybindings](docs/features/configurable-keybinding-system.md)

---

### 2. Multi-Backend Agents, Compute Slots & Structured Workflows

Switch across multiple local Agent backends with compute-slot menus, quota pool visibility, follow-up message queues, and token usage analytics—plus project-scoped Bots and reusable work modes.

![CCLink Studio v0.3.40 multi-backend compute slots and settings demo](docs/images/readme/agent-slots-demo.gif)

<div align="center">
  <sub><strong>Live demo (v0.3.40, isolated environment)</strong>: start a project conversation and draft a prompt → open the multi-backend compute slot menu → explore redesigned Providers & Keys, Appearance, and Editor settings.</sub>
</div>

<br />

| Agent Backend | Credentials & Runtime | Isolation & Highlights |
| --- | --- | --- |
| **Local Codex (Default)** | Connects to your locally installed Codex CLI and its own account/quota | Default for new local sessions; reports missing CLI or invalid auth explicitly without silent fallback |
| **Studio Built-In Claude** | Configure provider, API base URL, and API Key in `Settings > Agent` | Credentials stored in restricted local app storage; supports `managed` / `system` / `custom` runtime sources |
| **Local Claude** | Calls your locally installed `claude` CLI and its own login/subscription | Fully isolated from Built-In Claude; Studio never reads or copies its credentials |
| **Local agy** | Integrates local Antigravity CLI with slot-menu switching and handoff | Supports file edits, shell execution, restart resumption, and quota pool status |
| **OpenCode** | Optional external Agent backend configured on demand | Managed alongside other runtimes and sessions |

- **Bots & Delegated Affairs**: Create project-scoped Bots with clear goals and completion criteria that advance tasks and pause for user decisions when blocked (automated execution currently supports research affairs).
- **Work Modes & Task Files**: Five built-in short work modes (`.work.md`), long-term tasks (`.longterm.md`), plus custom item-by-item review and vendor comparison modes.
- **Model Usage Analytics**: Inspect observed calls and token consumption by workspace, category, and model.

> Docs (Chinese): [Agent System](docs/features/agent-system.md) · [Bots & Affairs](docs/features/ai-employees.md) · [Work Modes](docs/features/work-modes.md) · [Custom Work Modes](docs/features/custom-work-modes.md) · [Model Usage](docs/features/model-usage.md)

---

### 3. Hardware, EDA, 3D & Real Android Devices

Bring hardware engineering artifacts, physical devices, and project documentation into the same AI-assisted workspace.

- **KiCad Schematic & PCB Editing**: Edit KiCad schematics and boards directly in Studio, including placement/routing, ERC/DRC checks, and fabrication export (checks and export use your local KiCad installation; without KiCad, viewing, editing, and saving still work with an unverified badge).
- **Altium & Gerber Read-Only Preview**: Pan, zoom, toggle PCB layers, and review schematics/boards side by side with an Agent to trace nets and components.
- **STEP 3D & Free Modeling**: Inspect STEP enclosures, run surface slots/routing checks, and iterate with AI-assisted modeling.
- **Real Android Devices & Local Data Sources**: Connect your own USB or Wi-Fi ADB Android devices via `@yume-chan/adb` + `scrcpy`; query locally configured data sources in read-only mode.

![CCLink Studio Altium PCB read-only preview alongside Agent analysis](docs/images/readme/pcb-agent.jpg)

<div align="center">
  <sub>Real workbench (v0.1.134): Altium PCB read-only preview paired with Agent analysis (read-only; no circuit editing, DRC, or manufacturing checks).</sub>
</div>

> Docs (Chinese): [Altium Preview](docs/features/altium-readonly-preview.md) · [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [KiCad Board](docs/features/kicad-board-editor.md) · [STEP Design](docs/features/step-product-design.md) · [Android Device](docs/features/agent-device.md) · [Data Sources](docs/features/data-sources.md)

---

### 4. Fixed Workspaces, Fast Navigation & Observable Content Operations

The left navigation bar supports one-click collapse and an **All** capability drawer, paired with topbar Global Search (local files plus hardware/web search sources) and Command Palette. Three pinned fixed spaces reuse the exact same workspace activation, session binding, and restore engine as local projects:

| Fixed Space | Purpose |
| --- | --- |
| **My Space** | Personal notes and memory, reminders, diet tracking, and Tech Daily briefings |
| **My Company** | Company operations and accounts, standalone content creation, step-by-step observable article publishing, Android installed-app delivery, and read-only publication metrics collection |
| **Project Management** | Read-only R&D overview, product and project details, daily Markdown project journals, and GitHub commit/release tracking |

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/readme/navigation-and-themes.gif" alt="Collapsible navigation, global search, command palette, and appearance settings demo" />
      <br />
      <sub><strong>Fast navigation & personalization (live demo, v0.3.40)</strong>: project home, collapsible left nav, global search, command palette, and appearance/zoom settings.</sub>
    </td>
    <td width="50%">
      <img src="artifacts/article-day192-20260922/toutiao-plan-result.jpeg" alt="Observable step-by-step article publishing plan and verification" />
      <br />
      <sub><strong>Observable article publishing (historical test, v0.1.94)</strong>: step states, wait reasons, and public page verification (actual publishing requires user account and article authorization).</sub>
    </td>
  </tr>
</table>

> Docs (Chinese): [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) · [Project Management](docs/design/project-management-2026-12-16/README.md) · [Observable Publishing Protocol](docs/features/article-publishing-observable-execution-protocol.md) · [Unified Left Navigation](docs/features/unified-left-navigation.md) · [Project Sync](docs/features/project-sync-product-design.md)

---

### 5. Remote & Multi-Machine Collaboration (Opt-In)

| Channel | CCLink Login Required? | Capabilities & Boundaries |
| --- | --- | --- |
| **Hosts / SSH & Remote Desktop** | No | Manage local and SSH hosts, import `~/.ssh/config`, open remote SSH terminals, and view noVNC remote desktop tabs |
| **CodexHost Remote Projects** | No | Pair with your own CodexHost to open remote projects, browse/search/preview/download files (read-only), chat, approve/stop turns, and mount read-only terminal selections |
| **CCLink Managed Remote** | Optional | Account sign-in is decoupled from remote connection; pair with remote Agents (open-source agent at [`AwsomeName/agent`](https://github.com/AwsomeName/agent)) for bounded remote file edits, remote sessions, and remote PTY |

> Docs (Chinese): [CodexHost Integration](docs/features/codexhost-integration.md)

---

## Architecture & Design Trade-Offs

### Process Boundaries & Workspace Model

CCLink Studio enforces `contextIsolation: true` and `nodeIntegration: false`. The renderer never touches Node.js or the filesystem directly; every cross-process call passes through the typed `preload` allowlist and Zod contract validation before the main process arbitrates state and permissions.

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (React 19 + TypeScript + Zustand)"]
    UI["Workbench UI · Markdown (Tiptap) · Previews · Agent Panel · Terminal View"]
  end

  subgraph Preload["Preload Boundary (contextBridge + Zod Contracts)"]
    Bridge["Typed Allowlist API · Never Exposes Tokens or UserSig"]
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

<table>
  <tr>
    <td width="50%">
      <img src="promotion/assets/graphics/capability-map.png" alt="CCLink Studio workspace-centric capability map" />
      <br />
      <sub><strong>Single workspace source of truth</strong>: local files, Markdown, embedded browser, terminal, and Agents share one isolated, restorable workspace context.</sub>
    </td>
    <td width="50%">
      <img src="promotion/assets/graphics/workflow.png" alt="Four-step verifiable collaboration workflow" />
      <br />
      <sub><strong>Verifiable collaboration loop</strong>: gather context → define scope → execute authorized tools → review and save back to your local project.</sub>
    </td>
  </tr>
</table>

### Key Design Trade-Offs

Guided by [`docs/architecture.md`](docs/architecture.md), CCLink Studio makes deliberate engineering trade-offs:

| Dimension | Our Choice | Why |
| --- | --- | --- |
| **Local-First vs. Cloud Lock-In** | All local capabilities are 100% free and work offline from a single repo; remote domains activate strictly on demand | Login walls, cloud outages, or expired tokens never block local work; billing/entitlement boundaries stay on the cloud side |
| **Unified Permissions vs. Per-Module Guards** | Every Agent backend and UI surface shares the same main-process permission broker and domain services | Guarantees `Full Access / Auto / Strict` modes behave identically across tool listing, invocation, resumption, and execution—no hidden secondary allowlists |
| **Shared Core vs. Forked Implementations** | Local projects and fixed spaces, as well as local and remote sessions, share one state, context-menu, and recovery engine | Business differences are expressed via config and policy instead of parallel code paths, preventing cross-workspace leaks and UX drift |
| **Credentials (`NO_SYSTEM_KEYCHAIN`)** | Never reads or writes OS keychains (`safeStorage` / Apple Keychain); app credentials live in restricted local files while local CLI credentials stay owned by each CLI | Keeps OSS builds runnable without keychain prompts and cleanly isolates Built-In Claude from local CLI logins ([ADR 0011](docs/decisions/0011-release-signing-runtime-keychain-boundary.md) · [ADR 0050](docs/decisions/0050-two-claude-lanes-and-local-agent-credentials.md)) |
| **Thin Installer vs. Bundled Runtimes** | Does not bundle Claude runtimes inside the DMG; installs a pinned Studio-managed runtime on demand | Keeps installer size lean, decouples desktop releases from runtime updates, and preserves `managed` / `system` / `custom` choice ([ADR 0010](docs/decisions/0010-thin-runtime-package.md) · [ADR 0051](docs/decisions/0051-managed-claude-runtime-default.md)) |
| **Observable Verification vs. Black-Box Automation** | Browser automation attaches on demand (debugging port closed by default); article publishing runs as event-driven steps verified against actual page state | Eliminates silent failures and unverified self-reports; high-risk writes and public publishing require explicit user confirmation |
| **Focused External Tool Boundaries** | Android connects only to physical USB/Wi-Fi ADB devices (no SDK download or emulators); Altium stays read-only, while KiCad checks/export delegate to local KiCad | Focuses engineering effort on workbench integration and AI workflows while degrading cleanly when optional tools are absent |

### Core Tech Stack

| Layer | Technologies |
| --- | --- |
| Desktop & Build | Electron 43 · electron-vite · Vite · pnpm |
| Frontend & State | React 19 · TypeScript 5 (strict) · Zustand |
| Editors & Viewers | Tiptap / ProseMirror · CodeMirror 6 · xterm.js · Three.js · PDF.js |
| Automation & Devices | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` + `agent-device` |
| Contracts & Offline TTS | `@modelcontextprotocol/sdk` · Zod · `sherpa-onnx-node` (Kokoro TTS) |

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

Manage a background dev instance with the bundled scripts (`pnpm studio:start` runs `pnpm install` automatically if `node_modules` is missing):

```bash
pnpm studio:start    # Start or restart the background dev process
pnpm studio:status   # Check status
pnpm studio:logs     # View logs
pnpm studio:stop     # Stop the process
```

---

## Additional Details

### Runtime & Device Setup

<details>
<summary><strong>Agent Backends & Runtime Configuration</strong></summary>

- **Default Backend (Local Codex)**: Requires a compatible locally installed Codex CLI that is already signed in. Missing CLI or unsupported auth fails explicitly rather than silently falling back.
- **Two Isolated Claude Lanes**:
  - **Studio Built-In Claude**: Configure provider, API endpoint, and API Key under `Settings > Agent`. Keys are persisted by `CredentialService` in `userData/credentials/credentials.json` and never written to workspaces, general settings, or diagnostic logs.
  - **Local Claude**: Uses your locally installed `claude` CLI and its own login; Studio never reads or copies its credentials.
- **On-Demand Runtime**: Fresh installs default to the Studio-managed pinned version (`managed`), installed on demand from `Settings > Component Management`.
- References: [ADR 0022](docs/decisions/0022-codex-default-local-runtime.md) · [ADR 0050](docs/decisions/0050-two-claude-lanes-and-local-agent-credentials.md) · [Codex Verification](docs/testing/codex-default-local-agent.md) · [Claude Auth Isolation](docs/testing/claude-auth-isolation.md).

</details>

<details>
<summary><strong>Android Device Notes</strong></summary>

- Supports only your own physical USB or Wi-Fi ADB Android devices; does not download Android SDKs, create AVDs, launch emulators, or depend on hosted device farms.
- When `adb` is unavailable locally, the app launches normally and gracefully degrades Android features with guidance to configure `ANDROID_HOME` / `ANDROID_SDK_ROOT`.

</details>

<details>
<summary><strong>Full Capability Boundaries & Independent Components</strong></summary>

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
| Desktop payments, WebDAV, hosted device farms | Out of Scope | Billing/entitlement enforcement lives in cloud services; signing & notarization run only on protected release runners |

</details>

### Local Verification, Packaging & Repo Layout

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

### Documentation

> Note: Most detailed architecture, feature, and testing documents under `docs/` are maintained in Chinese.

| Area | Links |
| --- | --- |
| **Architecture & Contributing** | [Full Docs Index](docs/README.md) · [Architecture Constitution](docs/architecture.md) · [Development Guide](docs/development.md) · [ADR Index](docs/decisions/README.md) · [S0–S4 Stabilization](docs/stabilization.md) |
| **Core Workbench** | [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [Agent System](docs/features/agent-system.md) · [Context Actions](docs/features/context-action-system.md) · [Keybindings](docs/features/configurable-keybinding-system.md) |
| **Spaces, Hardware & Remote** | [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) · [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [Altium Preview](docs/features/altium-readonly-preview.md) · [CodexHost Integration](docs/features/codexhost-integration.md) · [Android Device](docs/features/agent-device.md) |
| **Security, Testing & Releases** | [Local Credentials](docs/features/local-credentials.md) · [Local Smoke Check](docs/ops/local-smoke-check.md) · [Package Target Check](docs/ops/package-target-check.md) · [OSS Release Runbook](docs/ops/oss-release-runbook.md) |

### License

Licensed under the [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE).
