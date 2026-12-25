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
  <a href="#why-cclink-studio-instead-of-vscode--codex--claude">Why CCLink Studio</a>
  ·
  <a href="#core-capabilities-in-detail">Key Capabilities</a>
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

![CCLink Studio realistic workbench UI animation: 3D mechanical design, KiCad PCB layout, split-view docs & visible browser publishing, and OPC company hub with compute slots](docs/images/readme/workbench-hero.gif)

<div align="center">
  <sub><strong>Interactive workbench tour (100% synthetic sample data, authentic Studio UI)</strong>: One consistent three-pane workspace — Left Resource & Capability List + Center Multi-Modal Artifact Workbench + Right Agent Control Panel — across engineering, content, and OPC operations.</sub>
</div>

---

## Why CCLink Studio Instead of VSCode / Codex / Claude?

CCLink Studio does not replace Codex or Claude—it natively hosts and orchestrates them. It exists to solve **structural gaps that existing tools cannot bridge on their own**:

| Existing Tool | Where It Shines | Structural Limitation | How CCLink Studio Solves It |
| --- | --- | --- | --- |
| **VSCode & Code IDEs** | Code editing & extensions | Architected around plain-text source files; **cannot natively embed an independent, multi-account real browser**. Yet much of real work happens in web portals (cloud console deploys on Alibaba/Tencent/AWS, government/enterprise form filings, content publishing, PCB ordering), forcing constant window switching and copy-pasting | Embeds real Chromium with isolated account profiles as a first-class tab right alongside local files and AI—fully visible and ready for human takeover at any moment |
| **Legacy CAD / EDA / Pro Suites** | Domain-specific authoring | Built in the pre-AI era with closed architectures and heavy silos; bolting on a chat sidebar cannot integrate AI into the live design canvas | Hosts 3D STEP inspection/modeling, native KiCad schematic/PCB editing, and Altium tours directly in one canvas while delegating heavy checks to local engines |
| **CLI / Chat-Only AI (Codex / Claude)** | Autonomous coding & shell | No unified visual workbench for non-code artifacts; when working on PCB copper, 3D cross-sections, PDF datasheets, web forms, or ledgers, experts cannot inspect and steer visually and beginners cannot see what is happening | Connects directly to your local Codex / Claude / agy while adding **Left Resource List + Center Visual Workbench + Right Agent Control Panel** so humans and AI co-create in one live workspace |

### Inspired by Linux's "Everything Is a File"

Whether it is source code, Markdown notes, a PDF chip datasheet, a PCB board (`.kicad_pcb`), a 3D enclosure (`.step`), a structured task (`.work.md`), or a live web page—everything is represented by a concrete file or inspectable artifact. CCLink Studio tears down the walls between them:

- **Left Pane (Resource & Capability List)**: Organizes every project file, datasheet, task tree, browser account, and custom capability in one place.
- **Center Pane (All-Type Artifact Viewer & Workbench)**: Opens and operates on **any file type and real web page** visually inside a single window (splitting into an upper visual artifact and lower verified step progress with two-way click-to-highlight).
- **Right Pane (Agent Interaction & Control Panel)**: Lets AI read and act across both the left-pane materials and the center-pane live workspace, with queued follow-ups and instant human takeover.

> **A Concrete End-to-End Example**: Imagine a hardware beginner ordering a prototype PCB on JLCPCB. Inside one Studio window, the **center pane** opens the local schematic/PCB alongside the chip's PDF datasheet; the **right pane** has AI read the datasheet, verify pinouts, and check manufacturing outputs; then in an **embedded real browser tab** inside the exact same window, AI uses those local project files to fill in board specs and upload production files step by step. **Every step is visual, stays inside one window, and lets a human step in anytime for parts selection, sign-off, or payment**—an experience no standalone VSCode, Codex, or Claude can deliver.

For **experienced practitioners**, AI handles heavy lifting while you click 3D faces to direct geometry edits, press `X` to take over PCB shove-routing, and inspect diffs before saving a new version. For **beginners and cross-domain builders**, interactive highlights, ratsnest/DRC pointers, and visible step plans turn professional tools into a live visual learning studio.

---

## Core Capabilities in Detail

### 1. 3D Mechanical Design: STEP Assembly Tuning & AI Free Modeling

Iterate on real `STEP` solids right inside the center canvas instead of guessing dimensions in plain text.

![CCLink Studio 3D mechanical design UI: STEP before/after overlay, click-surface prompting, OpenCascade geometry verification, and progress steps](docs/images/readme/feature-3d-cad.png)

- **Click-to-Prompt on Real Geometry**: Click any 3D face to send exact spatial coordinates plus reference photos straight to the Agent; supports curved slots, wire channels, static lid interference, hinge swing angles, and cross-hinge flex-cable checks.
- **Read-Only Originals + Overlay Diff**: Every edit generates a candidate version (`V2.step`, `V3.step`) with `Before / After / Overlay / Cross-Section` comparison so originals are never silently overwritten.
- **Parametric AI Free Modeling**: Built-in OpenCascade WASM (`replicad`) runs AI-generated parametric scripts inside a time- and memory-bounded worker thread, verifying valid solids and reporting measured bounding boxes and volume deltas across every revision.
- *Boundary*: Complex full-assembly tolerances still require human sign-off; verification relies on OpenCascade solid validity and measured geometry.

> Docs (Chinese): [STEP Mechanical Design](docs/features/step-product-design.md) · [AI Free Modeling](docs/features/ai-free-modeling.md)

---

### 2. Electronics & EDA: Native KiCad Editor & Altium Read-Only Tour

Keep schematics, PCB copper layers, component datasheets, and manufacturing checks side by side—letting AI assist while hardware engineers retain full manual control.

![CCLink Studio KiCad PCB editor UI: live trace routing, layer toggles, two-way DRC highlight, and PDF datasheet pin verification](docs/images/readme/feature-eda-pcb.png)

- **Native KiCad Schematic & PCB Editing**: Place footprints, draw custom board outlines, press `X` for live walkaround/shove routing, press `V` for vias, draw copper pours and keepouts, and watch an Agent lay out components and traces live (with focus view & screen recording).
- **Review Queue + Datasheet Cross-Checking**: Attach PDF datasheets so the Agent verifies pinouts and returns original page snapshots; AI traces stay in a pending review queue—accept all, undo, or press `X` to shove-route manually.
- **Local KiCad Verification + Altium Preview**: Press `⌘S` to invoke local KiCad in the background for DRC, zone fills, and Gerber/drill/BOM/pick-and-place export (editing and saving still work without KiCad with an unverified indicator); Altium & Gerber support layer toggles, component search, and interactive schematic tours.

> Docs (Chinese): [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [KiCad Board](docs/features/kicad-board-editor.md) · [Altium Preview](docs/features/altium-readonly-preview.md)

---

### 3. Docs, Visible Embedded Browser, Video & Observable Publishing

Write drafts, inspect live web pages, run real terminal commands, and manage observable publishing in split views—no black-box scripts or window juggling.

![CCLink Studio split-view UI: Markdown WYSIWYG editor, visible Chromium browser with isolated account profile, and observable step-by-step publishing plan](docs/images/readme/feature-docs-web.png)

- **Dual-Mode Markdown & Multi-Format Previews**: Tiptap WYSIWYG + CodeMirror source editing with autosave, external-change conflict protection, local image handling, and AI illustration; read-only previews for PDF, Word, Excel, and PPTX; voice input and offline Kokoro TTS.
- **Embedded Chromium & Global Account Catalog**: Isolated per-account browser profiles—sign in normally and save the active profile in place without relogging; detach browser tabs into separate windows; on-demand Playwright automation runs strictly in visible tabs.
- **Observable Publishing & Video Workbench**: Publishing breaks into event-driven verified steps (account & draft check → body & images → draft save → human release confirmation → public page verification) with restart recovery, physical Android app delivery, and read-only publication metrics; video workbench handles script-to-storyboard, assets, pay-per-call cloud video, and local FFmpeg MP4 export.
- **Real Terminal, Git, Data & Android**: Built-in `node-pty` terminal linked to chat code blocks (take over interactive prompts directly), Git status/diff/private sync, read-only local data sources, reviewed Cloudflare Worker deploys, and physical USB/Wi-Fi Android device control.

> Docs (Chinese): [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [Observable Publishing Protocol](docs/features/article-publishing-observable-execution-protocol.md) · [Local TTS](docs/features/local-tts.md) · [Conversation Command Run](docs/features/conversation-command-run.md)

---

### 4. Three-Layer Custom Capabilities & Local Git Sandboxed Apps

Shape the workbench around your own domain and business process instead of squeezing into static menus:

![CCLink Studio three-layer custom capabilities animation: L1 All Capabilities drawer, L2 custom Vendor Comparison work mode, and L3 sandboxed project dashboard app with source protection](docs/images/readme/feature-custom-capability.gif)

1. **L1 · Per-Project Capability Layout**: Pin, hide, or reorder entries from the top-left **All** drawer so hardware, writing, and company workspaces each surface their own tools—without touching data or granting extra permissions.
2. **L2 · Custom Reusable Work Modes (`Create Capability`)**: Build structured workflows from **Vendor Comparison** or **Item-by-Item Review** templates with custom fields, required checks, lead-time/budget caps, and ranking rules. Works **100% locally with zero model calls** or with optional AI suggestions; rule edits apply only to future runs while each historical run stays locked in its own `.work.md`.
3. **L3 · Sandboxed Personal & Project Business Apps**: Inside a Git-enabled **My Space** or local project, a dedicated **Customization Agent** builds and hot-reloads business pages, multi-frontend dashboards, and verified local backend services—no Studio rebuild needed. Main-process source protection blocks ordinary Agents and Bots from altering app code; executable changes require isolated preview and explicit data grants, with one-click fallback to the default view.

> Docs (Chinese): [Workspace Capabilities](docs/features/workspace-capabilities.md) · [Custom Work Modes](docs/features/custom-work-modes.md) · [Work Modes & Task Files](docs/features/work-modes.md)

---

### 5. One-Person Company (OPC) Operations Hub, Project Bots & Multi-Backend Slots

Three pinned spaces—**My Space**, **My Company**, and **Project Management**—share the exact same switching, session binding, and recovery engine as your specialized project workspaces while keeping data strictly isolated.

![CCLink Studio OPC Company Hub and multi-backend compute slot menu UI: real blocker overview, monthly ledger reconciliation, Bot affairs, and isolated AI backends](docs/images/readme/feature-opc-slots.png)

- **My Space (Personal Base)**: Notes, personal memory, diary-aggregated progress, reminders, diet logs, Tech Daily briefings, and custom personal apps.
- **My Company (OPC Hub)**: Real blocker overview (no fabricated health scores—every item drills down to original receipts, drafts, or affairs), business project mapping, monthly bank/receipt ledgers with AI classification suggestions and manual confirmation, decision cards, publishing operations, and after-sales tracking.
- **Project Management (R&D Overview)**: Read-only multi-project progress, daily Markdown logs, and GitHub commits/releases with side-by-side AI Q&A.
- **Three Collaboration Levels**: Interactive Chat → File-Based Tasks (`.work.md` short tasks & `.longterm.md` recurring watchdogs) → Project **Bots** that sign scope/acceptance contracts, orchestrate execution sessions by dependency, verify evidence, and ask only when human judgment is needed (*general affair templates are in progress; automated Bot execution currently covers research affairs*).
- **BYO Multi-Backend Compute Slots**: Switch freely among **Local Codex (Default)**, **Studio Built-In Claude** (API key), **Local Claude** (CLI login), **Local agy**, and **OpenCode** with strict credential isolation and explicit error reporting (never silently burning another backend's quota).

> Docs (Chinese): [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) · [Bots & Affairs](docs/features/ai-employees.md) · [Agent System](docs/features/agent-system.md) · [Model Usage](docs/features/model-usage.md)

---

### 6. Multi-Machine & Opt-In Remote Collaboration

Every remote channel is strictly opt-in; offline networks or unconfigured remotes never block local work.

![CCLink Studio Hosts Hub UI: managing SSH hosts, CodexHost LAN direct routes, noVNC remote desktop, and remote projects](docs/images/readme/feature-hosts-hub.png)

| Channel | CCLink Login Required? | Capabilities & Boundaries |
| --- | --- | --- |
| **Hosts / SSH & Remote Desktop** | No | Manage local and SSH hosts, import `~/.ssh/config`, one-click passwordless SSH setup, remote SSH terminals, and `noVNC` remote desktop tabs (kept alive across workspace switches) |
| **CodexHost Remote Projects** | No | Pair with your own CodexHost to open remote projects (read-only files), chat, approve/stop turns, and mount read-only terminal selections |
| **CCLink Managed Remote** | Optional Phone Login | Sign-in decoupled from connection; pair with open-source remote Agent ([`AwsomeName/agent`](https://github.com/AwsomeName/agent)) for bounded remote file edits, remote sessions, and remote PTY |

> **Built to Expand Across Disciplines**: The same three-pane architecture (visual artifact + solver adapter + verifiable run evidence + right-pane AI control) extends naturally to broader scientific and engineering domains. Design specs are already drafted in the repo for **AI Chips (memristor/SPICE)**, **Bionic Brain (connectome simulation)**, and **Remote Robotics Simulation (Isaac Sim / MuJoCo / ROS)** (design stage, not yet implemented), paving the way toward **protein modeling, biochemistry, and materials science**.

---

## Engineering Architecture & Design Trade-Offs

### Process Isolation & Single Source of Truth

CCLink Studio enforces `contextIsolation: true` and `nodeIntegration: false`. The renderer has no direct access to the filesystem, child processes, or secrets; all calls pass through a typed `preload` allowlist and runtime schema validation before the main process arbitrates state and permissions.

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
| **Local-First, Zero Login Wall** | All local capabilities are free forever and boot standalone from one repo; remote channels activate strictly on demand | Personal and OPC assets must keep working offline and never be locked behind cloud outages or logins |
| **No OS Keychain (`NO_SYSTEM_KEYCHAIN`)** | App runtime never touches macOS Keychain or `safeStorage`; user API keys live in restricted local files, while local CLI logins stay owned by each CLI | Eliminates keychain prompts, prevents cross-tool credential leaks, and keeps OSS builds runnable out of the box |
| **One Permission Broker & Shared Core** | Every Agent backend and UI shares the same main-process authorization (`Strict / Auto / Full Access`, with a toolless independent AI reviewer in `Auto`); fixed spaces, local projects, and remote workspaces share one switch/restore/command engine | Prevents secondary hidden allowlists, forked implementations, and stale UI state overwriting live runs |
| **Evidence Over AI Self-Reports** | PCB edits, 3D rebuilds, publishing, and deploys advance only on real tool receipts and verification checks; CAPTCHAs, payments, legal notices, account changes, and out-of-scope deletes always pause for a human | Keeps automation trustworthy; read-only originals and atomic writes prevent corrupted state |
| **Thin Installer & Graceful Degradation** | Managed Claude runtime, OCCT WASM, and scrcpy install on demand; KiCad / FFmpeg / adb delegate to local installations; missing tools degrade only their own capability | Keeps installer size lean and ensures missing optional tools never block app startup |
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

### Mobile Companion Apps (iOS / iPadOS & Android)

Alongside the macOS desktop workbench, CCLink also offers companion mobile apps so you can stay connected to your workspace on the go:

- **iPhone / iPad (iOS / iPadOS)**: Search for **CCLink** on the Apple App Store.
- **Android**: Download directly from the [CCLink Official Website (cclink.woniucoder.cn)](https://cclink.woniucoder.cn/).

### Contact & Community

Questions, feedback, custom workflow ideas, or cross-domain OPC collaboration inquiries are always welcome:

- **WeChat**: `464065503`
- **GitHub Issues**: [Report issues or suggest features](https://github.com/AwsomeName/cclink-studio/issues)

### License

Licensed under the [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE).
