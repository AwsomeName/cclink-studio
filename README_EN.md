<div align="center">

<img src="resources/icon.png" alt="CCLink Studio" width="88" height="88" />

# CCLink Studio

**A local-first AI desktop workbench for cross-domain professional work and One-Person Companies (OPCs).**<br />
Bring documents, live web tabs, 3D structures, circuits, video, and business ledgers into one interactive workspace—co-creating with AI on real artifacts and building custom capabilities on demand.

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
  <a href="#quick-start">Quick Start</a>
  ·
  <a href="#engineering-architecture--design-trade-offs">Architecture & Trade-Offs</a>
  ·
  <a href="#additional-details">Additional Details</a>
</p>

> **Local-First · Free & No Login Required** · **Built for All Domains, Not Just Coding** · **BYO AI (Your Own Accounts or APIs)**

</div>

<br />

![CCLink Studio single-window cross-modal loop animation: cross-checking a KiCad PCB against a PDF datasheet, fixing DRC clearance with two-way highlight, exporting Gerber files, auto-filling an embedded real browser fab order, and pausing before payment for human sign-off](docs/images/readme/workbench-hero-en.gif)

<div align="center">
  <sub><strong>Single-window cross-modal closed loop (100% synthetic sample data, authentic Studio dark UI)</strong>: Cross-checking a chip PDF datasheet against a KiCad PCB, passing local KiCad DRC, exporting Gerbers, uploading & filling specs in an embedded Chromium tab, and pausing automatically before checkout for human sign-off.</sub>
</div>

---

## Why CCLink Studio Instead of VSCode / Codex / Claude?

CCLink Studio does not replace Codex or Claude—it directly hosts and orchestrates them to bridge **architectural gaps that single-purpose tools cannot cross alone**:

| Existing Tool                           | Where It Shines             | Architectural Limitation                                                                                                                                                                                                                                                                                 | How CCLink Studio Solves It                                                                                                                                         |
| --------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **VSCode & Code IDEs**                  | Source editing & extensions | Built around plain-text files; **cannot natively embed an independent, multi-account real browser**. Yet critical real-world steps happen on the web (cloud deploys on AWS/Alibaba/Tencent, enterprise/government filings, content publishing, PCB fabrication quotes), forcing constant window juggling | Embeds real Chromium with isolated account profiles as a first-class tab beside local files—every browser action stays visible and ready for instant human takeover |
| **Legacy CAD / EDA Suites**             | Domain authoring standards  | Designed in the pre-AI era as closed silos; bolting on a chat box still leaves AI blind to live geometry, copper tracks, and cross-artifact context                                                                                                                                                      | Hosts 3D STEP inspection/modeling, native KiCad schematic/PCB editing, and Altium tours directly on canvas while delegating rule checks to local engines            |
| **CLI / Chat-Only AI (Codex / Claude)** | Autonomous coding & shell   | No visual workspace for non-code artifacts; when dealing with PCB copper, 3D cross-sections, PDF datasheets, web forms, or company ledgers, experts cannot point-and-steer visually and newcomers cannot follow what happened                                                                            | Connects straight to your local Codex / Claude / agy while providing a live visual canvas, verified evidence receipts, and hard human-in-the-loop gates             |

### Inspired by Linux's "Everything Is a File"

Whether it is source code, Markdown notes, a PDF chip datasheet, a PCB layout (`.kicad_pcb`), a 3D mechanical part (`.step`), a structured task (`.work.md`), or a live web page—every artifact has an inspectable representation. CCLink Studio unifies them in one consistent workbench:

- **Left Pane (Resource & Capability List)**: Organizes project files, datasheets, structured tasks, isolated browser accounts, and pinned domain capabilities.
- **Center Pane (All-Type Viewer & Split Visual/Evidence Workbench)**: Opens any domain artifact and real web tab natively in one window. **Entering a structured work mode automatically splits the center pane vertically**—an upper interactive visual artifact paired with a lower verified step/evidence pane featuring **two-way click-to-highlight**.
- **Right Pane (Agent Control Panel)**: Lets AI read and act across left-pane materials and the live center workspace, supporting queued follow-ups while pausing automatically at human sign-off boundaries.

> **See the Hero Loop Above — A Hardware Beginner Ordering a Prototype PCB (e.g., on JLCPCB)**: Even on a first board, you can open the local schematic/PCB side by side with the chip's PDF datasheet in the **center pane**, ask AI in the **right pane** to verify pinouts and silkscreen clearance, run local KiCad DRC, and export the Gerber package—then switch to an **embedded real browser tab** in the exact same window where AI uploads the zip, fills board thickness and ENIG surface finish per the datasheet, and **pauses automatically before order submission and payment** for your final check. **Fully visual, zero window switching, and human-steerable at every step.**

For **seasoned engineers**, AI handles repetitive setup while you click 3D faces to direct geometry changes, press `X` to take over PCB shove-routing, and inspect cross-sections before saving a new revision. For **beginners and cross-domain builders**, live highlights, pad pointers, and verified step plans turn complex engineering workflows into an approachable visual studio.

---

## Core Capabilities in Detail

### 1. 3D Mechanical Design: STEP Assembly Tuning & AI Free Modeling

Iterate directly on real `STEP` solids, hinge axes, and cross-section calipers instead of guessing dimensions in plain text.

![CCLink Studio 3D mechanical design UI: smart-glasses temple arm and curved hinge wire channel STEP overlay, section A-A wall caliper, click-surface prompting, and OpenCascade solid verification](docs/images/readme/feature-3d-cad-en.png)

- **Click-to-Prompt on 3D Surfaces**: Click any face on an enclosure or glasses temple arm (`Tell Agent Here`) to attach exact 3D coordinates and caliper reference photos; supports curved slots, straight/curved wire channels, static lid interference, hinge swing angles, and cross-hinge flex-cable envelope checks.
- **Read-Only Originals + Overlay Section Diff**: Edits always produce candidate revisions (`V2.step`, `V3.step`) with `Before / After / Overlay / Cross-Section Caliper` views—never silently overwriting `V1`.
- **Parametric AI Free Modeling**: Built-in OpenCascade WASM (`replicad`) executes parametric scripts inside a time- and memory-bounded worker thread, checking closed solid validity and reporting measured bounding boxes and volume deltas.
- _Boundary_: Full-assembly manufacturing tolerances and draft angles still require mechanical engineering sign-off; automated checks rely on OpenCascade solid validity and measured geometry.

> Docs (Chinese): [STEP Mechanical Design](docs/features/step-product-design.md) · [AI Free Modeling](docs/features/ai-free-modeling.md)

---

### 2. Electronics & EDA: Native KiCad Editor & Altium Read-Only Tour

Keep schematics, PCB copper routing, chip PDF datasheets, and hardware production checks in one place—combining AI assistance with 100% manual hardware control.

![CCLink Studio KiCad PCB editor UI: QFN/LQFP pad arrays, copper routing, layer panel, two-way DRC highlight on C14, and PDF datasheet verification](docs/images/readme/feature-eda-pcb-en.png)

- **Native KiCad Schematic & PCB Editing**: Place footprints, draw board outlines, press `X` for live walkaround/shove routing, press `V` for vias, draw copper pours and keepouts, and watch an Agent route components live (with focus view & screen recording).
- **Pending Review Queue + Datasheet Cross-Checking**: Mount PDF datasheets so the Agent verifies pin mappings and cites exact pages; AI-routed traces stay in a pending review queue without touching disk until you accept, undo, or press `X` to fine-tune manually.
- **Background KiCad Verification + Altium Preview**: Press `⌘S` to invoke local KiCad for DRC, zone refills, and Gerber / drill / BOM / pick-and-place export (viewing, editing, and saving still work without KiCad with an explicit unverified badge); Altium & Gerber support layer toggles, refdes search, and interactive schematic tours.

> Docs (Chinese): [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [KiCad Board](docs/features/kicad-board-editor.md) · [Altium Preview](docs/features/altium-readonly-preview.md)

---

### 3. Docs, Visible Embedded Browser, Video & Observable Publishing

Draft documents, operate real web portals, prepare video storyboards, and run observable publishing side by side—no headless black-box scripts.

![CCLink Studio split-view UI: Markdown WYSIWYG editor, visible Chromium browser with isolated account profile, and complete 7-step observable publishing plan](docs/images/readme/feature-docs-web-en.png)

- **Dual-Mode Markdown & Local Office/PDF Previews**: Tiptap WYSIWYG + CodeMirror 6 source editing with autosave, external-edit conflict protection, local images, and AI illustrations; read-only previews for PDF, Word, Excel, and PPTX; voice input and offline Kokoro TTS.
- **Embedded Chromium & Isolated Account Catalog**: Per-account isolated browser sessions—sign in normally and save the live session in place without relogging; detach tabs into separate windows; on-demand Playwright automation runs strictly inside visible tabs.
- **Observable Publishing & Video Projects**:
  - _Article Publishing_: `WebAffair` acts as single state owner driving receipt-verified steps (account check → draft SHA check → body fill → zero-broken-image verification → remote draft save → human release confirmation → live URL check), plus restart recovery, physical Android app delivery, and read-only publication metrics (_note: the observable step protocol and draft verification have landed; full public-release loops across platforms are being accepted batch-by-batch on live accounts_).
  - _Promotional Video_: Generates voiceover/storyboard projects and binds media assets from manuscripts (_pay-per-call confirmation for cloud video providers and local FFmpeg MP4 export pipelines are wired in code; current product polish prioritizes the voiceover-first loop_).
- **Real Terminal, Data, Cloudflare & Physical Android**: Built-in `node-pty` terminal linked to chat code blocks (jump in whenever a command awaits interactive input), bottom-left Git status/diff/private sync, read-only local data queries, linked Cloudflare Worker / Pages / D1 status & log inspection (with reviewed deploys and rollbacks for Workers wired to protected GitHub Actions workflows), and physical USB/Wi-Fi Android device control.

> Docs (Chinese): [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [Observable Publishing Protocol](docs/features/article-publishing-observable-execution-protocol.md) · [Local TTS](docs/features/local-tts.md) · [Conversation Command Run](docs/features/conversation-command-run.md)

---

### 4. Three-Layer Custom Capabilities & Local Git Sandboxed Apps

Adapt the workbench to your domain and business workflow instead of forcing your process into rigid menus:

![CCLink Studio three-layer custom capabilities animation: L1 All Capabilities drawer, L2 custom Vendor Comparison work mode, and L3 local Git sandboxed business app with main-process source protection](docs/images/readme/feature-custom-capability-en.gif)

1. **L1 · Per-Project Capability Layout**: Open the top-left **All** drawer to pin, hide, or reorder capabilities—keeping 3D & Hardware Production front-and-center for hardware repos while surfacing Ledgers & Promotion in company spaces, without altering permissions or background tasks.
2. **L2 · Custom Reusable Work Modes (`+ Create Capability`)**: Build structured modes from **Vendor Comparison** or **Item-by-Item Review** templates with custom fields, required rationales, lead-time/budget thresholds, and ranking rules. Runs **100% locally with zero model calls** (keeping sensitive quotes offline) or with optional AI analysis; rule updates affect only future runs while each completed run locks into its own `.work.md`.
3. **L3 · Sandboxed Personal & Project Business Apps**: In a Git-enabled **My Space** or local project, a dedicated **Customization Agent** authors and hot-reloads custom dashboards, multi-page views, and verified local backend services—no Studio rebuild required. Main-process write protection prevents ordinary Agents and Bots from tampering with app source; executable logic or real-data access previews on sample data first and activates only after your explicit review and data grant, with one-click fallback to the default home view.

> Docs (Chinese): [Workspace Capabilities](docs/features/workspace-capabilities.md) · [Custom Work Modes](docs/features/custom-work-modes.md) · [Work Modes & Task Files](docs/features/work-modes.md)

---

### 5. One-Person Company (OPC) Hub, Project Bots & Multi-Backend Compute Slots

Four pinned topbar spaces—**My Space**, **My Company**, **Project Management**, and **Hosts**—share the exact same workspace activation, session binding, and state-recovery core as your project tabs while keeping data strictly isolated.

![CCLink Studio OPC Company Hub and multi-backend compute slot menu UI: real blocker overview, 4 pending monthly ledger items, Bot decision card, and isolated AI compute slots](docs/images/readme/feature-opc-slots-en.png)

- **My Space (Personal Base)**: Notes, personal memory, diary-aggregated progress, reminders, diet logs, Tech Daily briefings, and personal sandboxed apps.
- **My Company (OPC Operations Hub)**: Surfaces real `Needs My Action` blockers (never fabricated health scores—every item drills down to raw receipts, drafts, or affairs); covers monthly bank/receipt imports with AI category suggestions (counted only after item-by-item human confirmation), business project attribution, decision cards, publishing operations, and after-sales follow-ups.
- **Project Management (R&D Overview)**: Read-only multi-project progress, daily Markdown project logs, and GitHub commits/releases with side-by-side AI Q&A.
- **Three Task Granularities**: Interactive Chat → Versioned short tasks (`.work.md`) and [scheduled tasks](docs/features/scheduled-tasks.md) for recurring checks → Project **Bots** that sign explicit scope, directory, and network-budget contracts, orchestrate sessions by dependency, and surface decision cards only when human judgment is required (_general affair templates are expanding; automated Bot execution currently covers research affairs_).
- **BYO Multi-Backend Compute Slots & Strict Isolation**: Switch among **Local Codex (Default)**, **Studio Built-In Claude** (Studio API Key), **Local Claude** (your CLI login), **Local agy**, and **OpenCode**. **If a selected backend is missing or unauthenticated, Studio reports an explicit error and never silently falls back to consume another account; automatic relay happens only when you explicitly configure a slot relay order and verified quota checks confirm the current pool is exhausted.**

> Docs (Chinese): [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) · [Bots & Affairs](docs/features/ai-employees.md) · [Agent System](docs/features/agent-system.md) · [Model Usage](docs/features/model-usage.md)

---

### 6. Hosts Hub & Opt-In Multi-Machine Collaboration

All cross-machine and remote channels are strictly opt-in; offline networks or sleeping remotes never block local work.

![CCLink Studio Hosts Hub UI: authentic HostsSidebar, read-only ssh config import, keep-alive SSH terminals, CodexHost read-only aggregation, and host operations assistant](docs/images/readme/feature-hosts-hub-en.png)

| Channel                       | CCLink Login Required? | Landed Capabilities & Honest Boundaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hosts Hub & SSH**           | No                     | Topbar fixed entry managing local and SSH hosts, read-only `~/.ssh/config` import (never edits config or copies private keys), one-click passwordless SSH public-key setup, optional host-scoped password injection via `sshpass -e`, **keep-alive SSH terminals across host/project switches**, and opt-in `Expose to AI` with per-command human confirmation on production-tagged hosts. _Note: `noVNC` remote desktop opens independently as a workbench tab today and is planned for Phase-2 integration into the Hosts hub_ |
| **CodexHost Remote Projects** | No                     | Pair with your own CodexHost to browse, search, preview, and download remote project files (remote files are read-only; edits run via the remote Agent). Supports **remote chat, approvals, turn stop, terminal snippet mounting, and interactive remote terminals on direct-connected hosts** (_Relay v2 and LAN shared folders do not provide remote terminals; Bots do not use remote compute slots_)                                                                                                                         |
| **CCLink Managed Remote**     | Optional Phone Login   | Top-right account login is decoupled from connecting remote services; pairs with the open-source remote Agent ([`AwsomeName/agent`](https://github.com/AwsomeName/agent)) for bounded remote file edits, remote sessions, and remote PTY (_Studio client and protocol gates are ready, activating capabilities as declared by the online paired remote Agent_)                                                                                                                                                                   |

> **Expanding to Broader Scientific Disciplines**: Combining visual domain artifacts, solver/engine adapters, verifiable run receipts, and right-pane AI control naturally extends beyond current modules. Early design specs are already drafted in this repo for **AI Chips (memristor/SPICE)**, **Bionic Brain (connectome simulation)**, and **Remote Robotics Simulation (Isaac Sim / MuJoCo / ROS)** (design stage, not yet implemented), with a clear path toward **protein modeling, biochemistry, and materials engineering**.

---

## Quick Start

### Option A: Download macOS Installer (Apple Silicon)

Download the latest `cclink-studio-<version>-arm64.dmg` from [GitHub Releases](https://github.com/AwsomeName/cclink-studio/releases/latest).

- Official releases are Developer ID signed and Apple notarized in protected GitHub Actions runners.
- Launch immediately with zero login required, including built-in stable-channel update checks.

### Option B: Run from Source (4 Commands)

**Requirements**: `macOS 13+` · `Node.js 20+` · `pnpm 11` (enable `corepack` to match `packageManager: pnpm@11.5.0` automatically, or use `pnpm 9+`)

```bash
git clone https://github.com/AwsomeName/cclink-studio.git
cd cclink-studio
pnpm install
pnpm dev
```

You can also manage a background dev instance with the bundled scripts (`pnpm studio:start` automatically installs dependencies if `node_modules` is missing):

```bash
pnpm studio:start    # Start or restart the background dev process
pnpm studio:status   # Check running status
pnpm studio:logs     # Tail logs
pnpm studio:stop     # Stop background process
```

---

## Engineering Architecture & Design Trade-Offs

### Process Isolation & Single Source of Truth

CCLink Studio enforces `contextIsolation: true` and `nodeIntegration: false`. The renderer never touches the filesystem, child processes, or credential files directly; every call passes through a typed `preload` allowlist and runtime Zod schema validation before the main process arbitrates state and permissions.

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (React 19 + TypeScript + Zustand)"]
    UI["Left Resource & Capability List · Center Split Visual/Evidence Workbench · Right Agent Panel"]
  end

  subgraph Preload["Preload Boundary (contextBridge + Runtime Schema Validation)"]
    Bridge["Minimal Typed Allowlist API · Never Exposes Tokens, UserSig, or Raw Secrets"]
  end

  subgraph Main["Electron Main Process (Single State Owner & Unified Permission Broker)"]
    Local["Local Services: FS · Git · Terminal (node-pty) · Browser (CDP) · EDA/3D · ADB · TTS"]
    Agents["AI Host: Codex · Two Claude Lanes · agy · OpenCode · Bot Runtime · Unified Auth & Review"]
    Remote["Opt-In Remote Domain: Hosts/SSH · Standalone noVNC · CodexHost · CCLink Remote"]
  end

  UI <--> Bridge
  Bridge <--> Local
  Bridge <--> Agents
  Bridge <--> Remote
```

### Six Core Design Trade-Offs

| Dimension                                          | Our Engineering Choice                                                                                                                                                                                                                                                           | Why                                                                                                                                          |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local-First, Zero Login Wall**                   | All local features run free with no login and boot standalone from this single repo; remote channels activate strictly on demand                                                                                                                                                 | Personal and OPC operations must remain usable offline and immune to cloud outages or account lock-in                                        |
| **No OS Keychain (`NO_SYSTEM_KEYCHAIN`)**          | App runtime never calls macOS Keychain, `safeStorage`, or `security`; Studio API keys live in restricted `userData` files, while local CLI logins remain untouched inside each CLI                                                                                               | Eliminates OS keychain popup spam, prevents cross-tool credential leakage, and keeps local OSS builds working out of the box                 |
| **One Permission Broker & Shared Core**            | Every Agent backend and UI shares one main-process permission broker (`Strict / Auto / Full Access`, with a toolless independent AI reviewer in `Auto`); fixed spaces, local projects, and remote workspaces share one switch/restore engine                                     | Prevents hidden per-module allowlists, forked codepaths, and UI race conditions                                                              |
| **Verified Receipts Over AI Self-Reports**         | PCB DRC, 3D solid rebuilds, publishing, and deploys advance only on real tool/DOM receipts; CAPTCHAs, payments, public releases, account changes, and out-of-scope deletes always pause for a human                                                                              | Keeps automation auditable; read-only originals and atomic file writes prevent half-written corruption                                       |
| **Thin Core & Tiered Heavy-Dependency Decoupling** | Managed Claude runtime stays out of the installer and downloads as a pinned version on demand; OpenCascade WASM and `scrcpy` ship built-in with integrity check & repair in Component Management; `KiCad`, `FFmpeg`, and `adb` delegate to local installs and degrade gracefully | Balances installer size, out-of-the-box reliability for core modeling/device views, and clean decoupling from multi-gigabyte external suites |
| **Cross-Workspace & Native-View Guards**           | Workspace switches carry generation tokens to discard stale async replies; browser automation binds `workspace + session + run + tab + isolated profile`; main process enforces a top protection line on native browser views                                                    | Prevents background runs from writing into the wrong repo, automating the wrong tab, or occluding the workbench tab bar                      |

### Core Tech Stack

| Layer                       | Technologies                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| Desktop & Build             | Electron 43 · electron-vite · Vite · pnpm                                                        |
| Frontend & State            | React 19 · TypeScript 5 (strict) · Zustand                                                       |
| Domain Views & Editors      | Tiptap / ProseMirror · CodeMirror 6 · Three.js · OpenCascade (`replicad`) · xterm.js · PDF.js    |
| Automation, Devices & Audio | Playwright over CDP · `node-pty` · `@yume-chan/adb` + `scrcpy` · `sherpa-onnx-node` (Kokoro TTS) |
| Contracts & Remote          | `@modelcontextprotocol/sdk` · Zod · `@novnc/novnc`                                               |

---

## Additional Details

### Runtime & Environment Notes

<details>
<summary><strong>Agent Backends, Compute-Slot Relay & Component Management</strong></summary>

- **Local Codex (Default)**: Uses your locally installed, signed-in compatible Codex CLI.
- **Two Strictly Isolated Claude Lanes**:
  - **Studio Built-In Claude**: Configure provider, API URL, and API Key in `Settings > Agent` (stored in `userData/credentials/credentials.json`, never in workspaces or logs). The installer does not bundle a Claude runtime; install the Studio-managed pinned runtime on demand in `Settings > Component Management`.
  - **Local Claude**: Invokes your locally installed `claude` CLI with its own login; Studio never reads or copies its credentials.
- **Local agy & OpenCode**: Supports local `agy` (both as an interactive compute slot and for delegated Bot steps) and external `OpenCode` backends under the exact same main-process permission broker.
- **Explicit Errors vs. Opt-In Quota Relay**: Missing CLIs or invalid auth report an explicit error without silently falling back to another backend; automatic slot relay triggers only when you configure a relay order and verified quota checks confirm the active pool is exhausted.
- **Built-In Component Check & Repair**: Built-in OpenCascade WASM and `scrcpy` components can be independently verified and repaired from `Settings > Component Management`.
- References (Chinese): [Codex Verification](docs/testing/codex-default-local-agent.md) · [Claude Auth Isolation](docs/testing/claude-auth-isolation.md) · [Local Credentials](docs/features/local-credentials.md).

</details>

<details>
<summary><strong>External Local Dependencies & Graceful Degradation (KiCad / FFmpeg / Android / sshpass)</strong></summary>

- **KiCad**: Viewing, editing, and saving schematics/PCBs works without KiCad installed (explicitly marked unverified); installing local KiCad unlocks background DRC, copper zone fills, and Gerber/BOM fabrication export.
- **FFmpeg**: Used for final MP4 synthesis in the video workbench; missing FFmpeg does not block manuscript, voiceover, or storyboard editing.
- **Android**: Supports only your own physical USB or Wi-Fi ADB devices (no SDK downloads or emulators); without `adb`, Studio launches normally and degrades Android features gracefully.
- **sshpass (Optional)**: Used only when an optional SSH login password is saved for a host (`sshpass -e` via environment variable, never command-line flags); standard SSH key auth requires nothing extra, and missing `sshpass` simply falls back to typing your password in the terminal.

</details>

<details>
<summary><strong>Open-Source Scope & Non-Goals</strong></summary>

CCLink Studio is the sole GPL-3.0-only open-source desktop app for CCLink and runs standalone from this repository. Cloud business services and the remote Agent runtime ([`AwsomeName/agent`](https://github.com/AwsomeName/agent) / npm `chatcc-agent`) are maintained and released separately. This repo excludes desktop payment UI, WebDAV sync, local Pro paywalls, open third-party plugin marketplaces, and hosted device farms; remote service entitlements are enforced server-side, and Developer ID signing / Apple notarization run exclusively on ephemeral protected release runners.

> **Optional Third-Party Realtime Component Notice**: The Tencent IM SDK (`@tencentcloud/chat`, a non-GPL-3.0 third-party package) used by the opt-in CCLink Managed Remote channel is **not bundled in this repository or its installers**. Only after explicit user confirmation when connecting to CCLink Managed Remote does Studio download a pinned version on demand from npm (with automatic `npmmirror` fallback), verify its SHA-512 / SHA-256 integrity, and execute it inside an isolated child process. Users can uninstall it anytime from `Settings > Component Management`, and all local features as well as SSH / CodexHost remain fully functional without it.

</details>

### Local Verification, Packaging & Repo Layout

```bash
# Typecheck, lint, format check, OSS boundary checks, unit tests, and build
pnpm verify

# Standalone desktop shell smoke suite (verifies local loops with zero login)
pnpm smoke:standalone

# Build a local Apple Silicon arm64 package in dist/ (ad-hoc signed)
pnpm package:local
```

> Local builds output `CCLink Studio 开源版` with ad-hoc signing only (no Developer ID signing, Apple notarization, or production release feeds). See [`docs/ops/package-target-check.md`](docs/ops/package-target-check.md) and [`docs/ops/local-smoke-check.md`](docs/ops/local-smoke-check.md).

```text
cclink-studio/
├── docs/                  # Architecture constitution, ADRs, feature specs & verification logs
├── scripts/               # Dev launchers, smoke suites, OSS boundary guards & release scripts
├── src/
│   ├── main/              # Electron main process, local services, AI host & opt-in remote domain
│   ├── preload/           # contextBridge minimal allowlisted API layer
│   ├── renderer/          # React workbench UI (Left list / Center split workbench / Right panel)
│   └── shared/            # Cross-process IPC contracts & Zod schemas
├── electron-builder.yml   # Open-source local packaging config (no release credentials)
└── package.json
```

### Documentation

> Note: Detailed architecture, feature, and verification documents under `docs/` are primarily written in Chinese.

| Area                              | Links                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Architecture & Contributing**   | [Full Docs Index](docs/README.md) · [Architecture Constitution](docs/architecture.md) · [Development Guide](docs/development.md) · [ADR Index](docs/decisions/README.md) · [Stabilization](docs/stabilization.md)                                                                                                                                                                         |
| **Collaboration & Customization** | [Workspace Capabilities](docs/features/workspace-capabilities.md) · [Custom Work Modes](docs/features/custom-work-modes.md) · [Work Modes & Task Files](docs/features/work-modes.md) · [Bots & Affairs](docs/features/ai-employees.md) · [Agent System](docs/features/agent-system.md)                                                                                                    |
| **Cross-Domain & OPC Spaces**     | [Document Editor](docs/features/document-editor.md) · [Browser Automation](docs/features/browser-automation.md) · [STEP Mechanical Design](docs/features/step-product-design.md) · [KiCad Schematic](docs/features/kicad-schematic-editor.md) · [KiCad Board](docs/features/kicad-board-editor.md) · [Personal & Company Spaces](docs/features/personal-company-spaces-product-design.md) |
| **Remote, Security & Releases**   | [CodexHost Integration](docs/features/codexhost-integration.md) · [Android Device](docs/features/agent-device.md) · [Local Credentials](docs/features/local-credentials.md) · [Local Smoke Check](docs/ops/local-smoke-check.md) · [OSS Release Runbook](docs/ops/oss-release-runbook.md)                                                                                                 |

### Mobile Companion Apps (iOS / iPadOS & Android)

All desktop local capabilities work standalone without signing in. If you opt into CCLink Managed Remote services, companion mobile apps let you check progress and continue tasks away from your Mac (_note: the mobile apps and official download portal currently primarily serve Chinese-speaking / managed-remote users_):

- **iPhone / iPad (iOS / iPadOS)**: Search for **CCLink** on the Apple App Store.
- **Android**: Download from the [CCLink Official Website (cclink.woniucoder.cn)](https://cclink.woniucoder.cn/).

### Contact & Community

Feedback, bug reports, custom capability ideas, and cross-domain OPC workflow discussions are welcome:

- **GitHub Issues**: [Report issues or request features](https://github.com/AwsomeName/cclink-studio/issues)
- **WeChat**: `464065503`

### License

Licensed under the [GNU General Public License v3.0 only (GPL-3.0-only)](LICENSE).
