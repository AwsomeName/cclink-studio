<div align="center">

<img src="resources/icon.png" alt="CCLink Studio" width="88" height="88" />

# CCLink Studio

**A local-first, cross-domain AI desktop workbench for One-Person Companies (OPCs) — uniting documents, web, 3D structures, circuits, video, accounts, and operations in one three-pane interactive workspace where humans and AI co-create on real artifacts and build custom capabilities on demand.**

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
  <a href="#core-interaction--key-capabilities">Key Capabilities</a>
  ·
  <a href="#engineering-architecture--design-trade-offs">Architecture & Trade-Offs</a>
  ·
  <a href="#quick-start">Quick Start</a>
  ·
  <a href="#additional-details">Additional Details</a>
</p>

> **Local-First & Free Forever (No Login)** · **Built for All Domains, Not Just Coding** · **BYO AI (Your Own Accounts or APIs)**

</div>

<br />

![CCLink Studio three-pane cross-domain interactive demo: 3D mechanical design, KiCad PCB layout, visible web publishing, and OPC custom capabilities](docs/images/readme/workbench-architecture.gif)

<div align="center">
  <sub><strong>Concept animation (100% synthetic sample data)</strong>: One consistent layout — Top Space Switcher + Left Resource & Capability List + Center Multi-Modal Viewer & Workbench + Right Agent Control Panel — across 3D, circuits, publishing, and OPC operations.</sub>
</div>

---

## Core Interaction & Key Capabilities

### 1. The Three-Pane Workbench: Expert Control & Visual Learning for Beginners

CCLink Studio is neither another code-only IDE nor a black-box "prompt once and pray" generator. Because the quality of AI output depends heavily on human taste, judgment, and domain experience, Studio puts real professional artifacts and live execution steps directly in front of you:

- **Left Pane (Resource & Capability List)**: Top capability grid plus a persistent **All** drawer (pin, hide, reorder, or create custom capabilities); lower list dynamically switches to the active resource index (file tree, task files, Bot affairs, browser accounts, calendars, or project apps).
- **Center Pane (All-Type Artifact Viewer & Professional Workbench)**: Multi-tab, split-view, and detachable browser windows. Inside structured work modes, it splits into **Upper & Lower panels**—visual domain artifacts on top (3D assemblies & cross-sections, PCB copper & routing, visible web pages, video timelines, docs, or ledgers) and live step progress, verification evidence, and action buttons below, with **two-way highlight & click-to-locate**.
- **Right Pane (Agent Interaction & Control Panel)**: Attach files, PDF datasheets, web pages, or photos via `@`, switch local AI backends (compute slots) and permission levels, queue follow-up prompts while a run is active, and approve, steer, or stop actions at any moment.

![Human-in-the-loop interactive co-creation: expert intervention and beginner visual learning](docs/images/readme/human-ai-loop.gif)

<div align="center">
  <sub><strong>Human-in-the-loop co-creation (concept animation)</strong>: Never silently overwrite originals—experts refine directly while newcomers learn visually.</sub>
</div>

- **For Experienced Practitioners (Precise Intervention & Instant Takeover)**: Click any 3D face to send exact spatial coordinates to the Agent and compare before/after cross-sections before saving `V2.step`; watch an Agent route KiCad PCB traces live, undo with one click, or press `X` to take over push-and-shove routing yourself; attach a PDF datasheet so the Agent returns verified pinout page screenshots; take over visible browser tabs whenever fine judgment or verification is needed.
- **For Cross-Domain Learners & Beginners (Visual Learning Environment)**: Inspect 3D solids, interactive Altium schematic tours, PCB ratsnest/DRC highlights, and step-by-step publishing plans without first mastering a dozen heavyweight desktop suites—ask the Agent right next to the artifact and learn as you build.

---

### 2. Cross-Domain Workspaces Beyond Programming

Code is just one of many materials here. Studio hosts diverse professional artifacts in one interface while delegating heavy domain solvers to background engines:

| Domain | What Works Today in Studio | Honest Boundaries |
| --- | --- | --- |
| **3D Mechanical Design** | **STEP Assembly & Enclosure Tuning** (alignment, surface-click prompting, curved slots & wire channels, static lid interference, hinge swing checks, before/after overlay); **AI Free Modeling** (built-in OpenCascade WASM parametric STEP generation with version chains and measured dimensions/volume diffs). | Full complex assembly tolerances still require human engineering sign-off; AI modeling relies on OpenCascade valid-solid checks and measured geometry. |
| **Electronics & EDA** | **Native KiCad Schematic & PCB Editor** (symbol/footprint placement, arbitrary board outlines, live walkaround/shove routing, copper pours, live Agent layout viewing & recording, background local KiCad DRC & fabrication export); **Altium & Gerber Read-Only Preview** (layer toggles, component lookup, interactive schematic tour). | DRC, copper fills, and Gerber/BOM export delegate to a locally installed KiCad (viewing, editing, and saving still work without KiCad with an unverified badge); Altium is strictly read-only. |
| **Docs, Office & Web** | Dual WYSIWYG (Tiptap) + source (CodeMirror) Markdown with autosave, conflict protection, and AI illustration; PDF / Word / Excel / PPTX previews; voice input & offline Kokoro TTS; embedded Chromium with isolated multi-account sessions and on-demand Playwright automation. | Office previews are read-only; browser debugging stays off by default; CAPTCHAs, payments, and sensitive submissions always hand back to you. |
| **Video & Content Operations** | **Promotional Video Workbench** (script-to-storyboard, narration, asset search, pay-per-call cloud video confirmation, local FFmpeg MP4 export); **Observable Article Publishing** (step-by-step state, draft save, public-page verification, restart recovery), Android installed-app delivery, and read-only publication metrics. | Video rendering requires local FFmpeg; public publishing requires explicit per-account and per-article authorization. |
| **Engineering, Cloud, Data & Devices** | Real interactive `node-pty` terminal (run chat code blocks directly and take over input), Git status & private sync, read-only local data sources, Cloudflare Worker status/logs/reviewed deploy, physical USB/Wi-Fi Android device control via ADB + scrcpy. | Android connects only to your own physical devices (no SDK download or emulators); data sources are read-only. |

> **Designed to Scale Across Disciplines**: The shared pattern—visual domain artifacts + solver/engine adapters + verifiable run evidence + right-pane AI control—naturally extends beyond today's domains. Design specifications already exist in the repo for **AI Chips (memristor/SPICE)**, **Bionic Brain (connectome simulation)**, and **Remote Robotics Simulation (Isaac Sim / MuJoCo / ROS)** (design stage, not yet implemented), paving the way toward **protein modeling, biochemistry, and materials science**.

---

### 3. Three-Layer Custom Capabilities & Sandboxed Apps

Instead of locking every profession into static menus, Studio lets users shape their own tools across three progressive layers:

![Three-layer custom capabilities: layout customization, reusable work modes, and sandboxed apps](docs/images/readme/custom-capabilities.png)

<div align="center">
  <sub><strong>Three-layer customizability (concept diagram)</strong>: From workspace capability layout to reusable work modes to sandboxed business apps in your own Git repo.</sub>
</div>

1. **Per-Workspace Capability Layout**: Pin, hide, or reorder capabilities from the top-left **All** drawer so hardware projects, writing workspaces, and company spaces each look like the exact tool they need to be—without touching underlying data or background runs.
2. **Custom Reusable Work Modes (`Create Capability`)**: Build structured workflows from built-in templates (**Vendor Comparison**, **Item-by-Item Review**) with custom fields, required checks, lead-time/budget caps, and ranking rules. Runs **100% locally without a model** or with optional AI advice; updating rules affects only future runs while historical `.work.md` records keep their original quotes, rules, and decisions intact.
3. **Custom Personal Apps & Project Business Pages**: Inside a Git-enabled **My Space** or local project, a dedicated **Customization Agent** can build and hot-reload custom business pages, dashboards, and verified local backend services—no Studio rebuild required. Main-process source protection prevents ordinary Agents and Bots from altering app code; executable changes require isolated preview and explicit user confirmation before receiving scoped data permissions, with one-click fallback to the default view.

---

### 4. Three Collaboration Granularities & One-Person Company (OPC) Platform

#### Three Levels of Human-AI Collaboration
- **Interactive Chat**: Step-by-step co-working alongside open docs, boards, 3D parts, or web pages.
- **Tasks as Files (`.work.md` / `.longterm.md`)**: Short tasks and recurring watchdogs live as readable Markdown files inside your project—versionable in Git and legible outside Studio, while opening inside Studio as split visual/progress workbenches.
- **Project Bots & Affairs**: Agents execute steps; Bots own outcomes. Create project-scoped Bots that draft a scope-and-acceptance contract, spawn or reuse execution sessions by dependency, verify evidence, and surface a single decision card in the right pane only when human judgment is required (*note: general affair templates are under active development; automated Bot execution currently covers research affairs*).

#### OPC Space Architecture + BYO Multi-Backend AI & Opt-In Multi-Machine Channels

![One-Person Company (OPC) ecosystem: My Space, My Company, Project Management, cross-domain projects, BYO AI, and opt-in remote channels](docs/images/readme/opc-ecosystem.png)

<div align="center">
  <sub><strong>One-Person Company (OPC) workbench map (concept diagram)</strong>: Three fixed spaces + unlimited cross-domain projects + BYO compute & opt-in remote reach.</sub>
</div>

- **My Space (Personal Base)**: Notes, personal memory, diary-aggregated progress, reminders, diet logs, Tech Daily briefings, and custom personal pages.
- **My Company (OPC Operations Hub)**: Real blocker overview (no fabricated health scores—every item drills down to original records), business projects, monthly bank/receipt ledgers, standalone content creation, observable publishing, publication metrics, and customer/after-sales tracking.
- **Project Management (R&D Overview)**: Read-only aggregation of multi-project progress, daily Markdown journals, and GitHub commits/releases with side-by-side AI Q&A.
- **BYO AI & Three Opt-In Remote Channels**:
  - Switch freely among **Local Codex (Default)**, **Studio Built-In Claude**, **Local Claude**, **Local agy**, and **OpenCode** with isolated credentials and explicit error reporting (never silently falling back to burn another account's quota).
  - Enable on demand: **Hosts / SSH & noVNC Remote Desktop (no login)**, **CodexHost Remote Projects (no login, read-only files)**, and **CCLink Managed Remote (optional login, pairing with open-source [`AwsomeName/agent`](https://github.com/AwsomeName/agent))**.

---

## Engineering Architecture & Design Trade-Offs

### Process Isolation & Single Source of Truth

CCLink Studio enforces `contextIsolation: true` and `nodeIntegration: false`. The renderer cannot touch the filesystem, child processes, or secrets directly; every request passes through a typed `preload` allowlist and runtime schema validation before the Electron main process arbitrates state and permissions.

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (React 19 + TypeScript + Zustand)"]
    UI["Left Resource List · Center Artifact & Task Workbench · Right Agent Control Panel"]
  end

  subgraph Preload["Preload Boundary (contextBridge + Runtime Schema Validation)"]
    Bridge["Minimal Allowlist API · Never Exposes Tokens, UserSig, or Raw Secrets"]
  end

  subgraph Main["Electron Main Process (Single State Owner & Permission Broker)"]
    Local["Local Services: FS · Git · Terminal (node-pty) · Browser (CDP) · EDA/3D · ADB · TTS"]
    Agents["AI Host: Codex · Two Claude Lanes · agy · OpenCode · Bot Runtime · Unified Auth & Review"]
    Remote["Opt-In Remote Domain: Hosts/SSH · noVNC · CodexHost · CCLink Remote"]
  end

  UI <--> Bridge
  Bridge <--> Local
  Bridge <--> Agents
  Bridge <--> Remote
```

### Six Core Design Trade-Offs

| Dimension | Our Choice | Why |
| --- | --- | --- |
| **Local-First, Zero Login Wall** | All local capabilities are free forever and boot standalone from one repo; remote channels activate strictly on demand | Personal and OPC assets must keep working offline and never be held hostage by cloud outages or logins |
| **No OS Keychain (`NO_SYSTEM_KEYCHAIN`)** | App runtime never touches macOS Keychain or `safeStorage`; user API keys live in restricted local files, while local CLI logins stay owned by each CLI | Eliminates keychain prompt fatigue, avoids cross-tool credential contamination, and keeps OSS builds runnable out of the box |
| **One Permission Broker & Shared Core** | Every Agent backend and UI shares the same main-process authorization (`Strict / Auto / Full Access`, with a toolless independent AI reviewer in `Auto`); fixed spaces, local projects, and remote workspaces share one switch/restore/command engine | Prevents secondary hidden allowlists, parallel forked implementations, and stale UI state overwriting live background work |
| **Evidence Over AI Self-Reports** | PCB edits, 3D rebuilds, publishing, and deploys advance only on real tool receipts and verification checks; CAPTCHAs, payments, legal notices, account changes, and out-of-scope deletes always pause for a human | Keeps automation trustworthy; read-only originals and atomic writes prevent half-baked corruption |
| **Thin Installer & Graceful Degradation** | Heavy external engines aren't stuffed into the DMG: managed Claude runtime, OCCT WASM, and scrcpy install on demand; KiCad / FFmpeg / adb delegate to local installations; missing tools degrade only their own capability | Keeps installer size lean and ensures missing optional tools never block app startup |
| **Cross-Workspace & Native-View Guards** | Workspace switches carry generation tokens to drop stale responses; browser automation binds `workspace + session + run + tab + profile`; main process owns native browser view bounds with a top protection line | Eliminates cross-project write races, wrong-tab automation, and native browser views occluding the tab bar |

### Core Tech Stack

| Layer | Technologies |
| --- | --- |
| Desktop & Build | Electron 43 · electron-vite · Vite · pnpm |
| Frontend & State | React 19 · TypeScript 5 (strict) · Zustand |
| Domain Views & Editors | Tiptap / ProseMirror · CodeMirror 6 · Three.js · OpenCascade (`replicad`) · xterm.js · PDF.js |
| Automation, Devices & Audio | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` · `sherpa-onnx-node` (Kokoro TTS) |
| Contracts & Remote | `@modelcontextprotocol/sdk` · Zod · `@novnc/novnc` |

---

## Quick Start

### Option A: Download macOS Installer (Apple Silicon)

Download the latest `cclink-studio-<version>-arm64.dmg` from [GitHub Releases](https://github.com/AwsomeName/cclink-studio/releases/latest).

- Official releases are Developer ID signed and Apple notarized in protected GitHub Actions runners.
- Launch directly with no sign-in required, with built-in stable-channel update checks.

### Option B: Run from Source

**Requirements**: `macOS 13+` · `Node.js 20+` · `pnpm 9+` (repo declares `pnpm@11.5.0`)

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

Manage a background dev instance with the bundled scripts (`pnpm studio:start` runs `pnpm install` if `node_modules` is missing):

```bash
pnpm studio:start    # Start or restart the background dev process
pnpm studio:status   # Check status
pnpm studio:logs     # View logs
pnpm studio:stop     # Stop the process
```

---

## Additional Details

### Runtime & Environment Notes

<details>
<summary><strong>Agent Backends & Runtime Setup</strong></summary>

- **Default Backend (Local Codex)**: Requires a compatible locally installed Codex CLI that is signed in; missing CLI or invalid auth reports an explicit error without silently falling back to another backend.
- **Two Isolated Claude Lanes**:
  - **Studio Built-In Claude**: Configure provider, API URL, and API Key in `Settings > Agent` (persisted in `userData/credentials/credentials.json`, never in workspaces or logs).
  - **Local Claude**: Calls your locally installed `claude` CLI using its own login; Studio never reads or copies its credentials.
- **On-Demand Runtime**: Fresh installs do not bundle a Claude runtime; install the Studio-managed pinned version (`managed`) on demand from `Settings > Component Management`.
- References: [Codex Verification](docs/testing/codex-default-local-agent.md) · [Claude Auth Isolation](docs/testing/claude-auth-isolation.md) · [Local Credentials](docs/features/local-credentials.md).

</details>

<details>
<summary><strong>External Tool Dependencies & Graceful Degradation (KiCad / FFmpeg / Android)</strong></summary>

- **KiCad**: Viewing, editing, and saving schematics/PCBs works even without KiCad installed (clearly marked unverified); installing KiCad locally enables full DRC and fabrication export.
- **FFmpeg**: Used for final MP4 synthesis in the video workbench; missing FFmpeg does not block script or storyboard editing.
- **Android**: Supports only your own physical USB or Wi-Fi ADB devices (no SDK download or emulators); without `adb`, Studio boots normally and degrades Android features gracefully.

</details>

<details>
<summary><strong>Open-Source Scope & Non-Goals</strong></summary>

CCLink Studio is the sole GPL-3.0-only open-source desktop application for CCLink and boots standalone from this repository. Cloud services and the remote Agent runtime ([`AwsomeName/agent`](https://github.com/AwsomeName/agent) / npm `chatcc-agent`) are maintained and released independently. This repo excludes desktop payment flows, WebDAV sync, local Pro paywalls, open third-party plugin marketplaces, and hosted device farms; remote entitlements are enforced server-side, and signing/notarization run only on protected release runners.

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
│   ├── main/              # Electron main process, local services, AI host & opt-in remote domain
│   ├── preload/           # contextBridge allowlisted API layer
│   ├── renderer/          # React workbench UI (Left list / Center workbench / Right control panel)
│   └── shared/            # Cross-process IPC contracts & Zod schemas
├── electron-builder.yml   # Open-source local packaging config (no release credentials)
└── package.json
```

### Documentation

> Note: Detailed architecture, feature, and verification docs under `docs/` are primarily written in Chinese.

| Area | Links |
| --- | --- |
| **Architecture & Contributing** | [Full Docs Index](docs/README.md) · [Architecture Constitution](docs/architecture.md) · [Development Guide](docs/development.md) · [ADR Index](docs/decisions/README.md) · [Stabilization](docs/stabilization.md) |
| **Collaboration & Customization** | [Workspace Capabilities](docs/features/workspace-capabilities.md) · [Custom Work Modes](docs/features/custom-work-modes.md) · [Work Modes & Task Files](docs/features/work-modes.md) · [Bots & Affairs](docs/features/ai-employees.md) · [Agent System](docs/features/agent-system.md) |
| **Cross-Domain & OPC Spaces** | [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [STEP Mechanical Design](docs/features/step-product-design.md) · [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [KiCad Board](docs/features/kicad-board-editor.md) · [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) |
| **Remote, Security & Releases** | [CodexHost Integration](docs/features/codexhost-integration.md) · [Android Device](docs/features/agent-device.md) · [Local Credentials](docs/features/local-credentials.md) · [Local Smoke Check](docs/ops/local-smoke-check.md) · [OSS Release Runbook](docs/ops/oss-release-runbook.md) |

### License

Licensed under the [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE).
