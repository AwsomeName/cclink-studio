(() => {
  'use strict'

  const PROTO_STATES = [
    { id: 1, label: '1 轻量起步' },
    { id: 2, label: '2 看片评审(默认)' },
    { id: 3, label: '3 AI理解与大纲' },
    { id: 4, label: '4 多视频混排' },
    { id: 5, label: '5 画布取景遮挡' },
    { id: 6, label: '6 多版本与删减对照' },
    { id: 7, label: '7 空槽补片与导出预检' },
  ]

  const NAV_ITEMS = [
    { id: 'home', label: '首页', icon: '⌂' },
    { id: 'files', label: '文件', icon: '▤' },
    { id: 'progress', label: '进度', icon: '◔' },
    { id: 'refresh', label: '刷新', icon: '↻' },
    { id: 'sync', label: '同步', icon: '⇄' },
    { id: 'settings', label: '设置', icon: '⚙' },
    { id: 'assign', label: '交办', icon: '☍' },
    { id: 'bot', label: 'Bot', icon: '◈' },
    { id: 'chat', label: '会话', icon: '💬' },
    { id: 'term', label: '终端', icon: '❯_' },
    { id: 'browser', label: '浏览器', icon: '⊞' },
    { id: 'write', label: '写作', icon: '✎' },
    { id: 'video', label: '视频创作', icon: '🎬', active: true },
  ]

  const BASE_ASSETS = {
    'rec-a': {
      id: 'rec-a',
      badge: 'A',
      badgeClass: 'badge-a',
      tagClass: 'tag-a',
      shortTag: 'A 录屏',
      name: '2026-12-22_01-47-46.mp4',
      relPath: '录屏/2026-12-22_01-47-46.mp4',
      meta: '1920×810 · 246s · 引用 · 含伴生轨',
      hasAudio: false,
      framingMode: 'studio-split',
    },
    'shot-b': {
      id: 'shot-b',
      badge: 'B',
      badgeClass: 'badge-b',
      tagClass: 'tag-b',
      shortTag: 'B 实拍',
      name: '戒指实物微距竖拍.mp4',
      relPath: '素材/戒指实物微距竖拍.mp4',
      meta: '1080×1920 · 18s · 已归档 · 含原声',
      hasAudio: true,
      framingMode: 'native-vertical',
    },
  }

  function makeShort60Clips() {
    return [
      {
        id: 'c1',
        assetId: 'rec-a',
        start: 26.5,
        duration: 11.5,
        locked: true,
        keepAudio: false,
        sceneKind: 'pcb-place',
        title: '发出继续 → 70 元件落板与保留',
        subtitle: '输入「继续」，70 个元件自动排入环形板框并人工确认保留',
        gapAfter: { seconds: 18.0, range: '45.0–63.0s', reason: '等待模型思考与空白静止' },
      },
      {
        id: 'c2',
        assetId: 'rec-a',
        start: 63.0,
        duration: 9.5,
        locked: false,
        keepAudio: false,
        sceneKind: 'pcb-route-1',
        title: '首轮走线方案选择与预览',
        subtitle: '对比两套扇出策略，选定内圈优先走线方案',
        gapAfter: { seconds: 25.0, range: '72.5–97.5s', reason: '重复 DRC 日志滚动' },
      },
      {
        id: 'c3',
        assetId: 'rec-a',
        start: 176.0,
        duration: 11.0,
        locked: false,
        keepAudio: false,
        sceneKind: 'pcb-57',
        title: '走线收敛：飞线降至 57 条',
        subtitle: '180.6s 状态栏稳定显示：未连接飞线由 96 降至 57 条',
        readingAt: 180.6,
        cueChecked: false,
        gapAfter: { seconds: 24.0, range: '187.0–211.0s', reason: '常规铺铜等待' },
      },
      {
        id: 'c4',
        assetId: 'rec-a',
        start: 211.0,
        duration: 10.0,
        locked: true,
        keepAudio: false,
        sceneKind: 'pdf',
        warnReview: '211.0s 切屏打开芯片 PDF',
        title: '翻阅芯片手册第8页 → 发图核对',
        subtitle: '打开 nRF52840 手册截图天线净空区，发给助手交叉核对',
      },
      {
        id: 'c5',
        assetId: 'rec-a',
        start: 221.0,
        duration: 10.0,
        locked: false,
        keepAudio: false,
        sceneKind: 'pcb-final',
        title: '回到板图更新天线净空区',
        subtitle: '按手册修正禁布区，保留真实复核链路',
      },
      {
        id: 'c6',
        assetId: 'rec-a',
        start: 227.0,
        duration: 8.0,
        locked: false,
        keepAudio: false,
        sceneKind: 'pcb-end',
        title: '如实保留待处理项收尾',
        subtitle: '当前仍余 39 条未连接与 6 处短路提示，留待下一轮精修',
      },
    ]
  }

  function makeLong160Clips() {
    return [
      {
        id: 'l1',
        assetId: 'rec-a',
        start: 10.0,
        duration: 35.0,
        locked: true,
        keepAudio: false,
        sceneKind: 'pcb-place',
        title: '完整初始化与 70 元件落板全过程',
        subtitle: '从空白环板载入网表，发出继续后 70 个元件落板',
      },
      {
        id: 'l2',
        assetId: 'rec-a',
        start: 58.0,
        duration: 44.0,
        locked: false,
        keepAudio: false,
        sceneKind: 'pcb-route-1',
        title: '多轮走线尝试与 DRC 检查日志',
        subtitle: '逐项展开 DRC 检查面板对比走线阻抗与过孔数',
      },
      {
        id: 'l3',
        assetId: 'rec-a',
        start: 138.5,
        duration: 48.5,
        locked: false,
        keepAudio: false,
        sceneKind: 'pcb-57',
        title: '焊盘放大检查与飞线降至 57 条',
        subtitle: '放大核查 QFN 焊盘间距，未连接飞线收敛至 57 条',
      },
      {
        id: 'l4',
        assetId: 'rec-a',
        start: 211.0,
        duration: 32.0,
        locked: true,
        keepAudio: false,
        sceneKind: 'pdf',
        warnReview: '211.0s 切屏打开 PDF',
        title: '翻手册发图核对 + 留尾 39 条未连接',
        subtitle: '对照 PDF 第 8 页净空参数，如实记录剩余 39 条飞线',
      },
    ]
  }

  function makeRaw246Clips() {
    return [
      {
        id: 'r1',
        assetId: 'rec-a',
        start: 0,
        duration: 246.0,
        locked: false,
        keepAudio: false,
        sceneKind: 'pcb-57',
        warnReview: '235.0s 误切无关 3D 模型',
        title: '原始录屏全长直通（未剪辑）',
        subtitle: '原片完整 246.0 秒（含思考等待与末尾切屏）',
      },
    ]
  }

  function makeMultiClips() {
    const base = makeShort60Clips()
    return [
      {
        id: 'm0',
        assetId: 'shot-b',
        start: 1.5,
        duration: 4.5,
        locked: true,
        keepAudio: true,
        sceneKind: 'macro-ring',
        title: '手机实拍：蓝牙戒指柔性板成品近景',
        subtitle: '【真人原声】这就是刚在 Studio 里和 AI 一起排出来的戒指电路板',
      },
      ...base.slice(0, 4),
      {
        id: 'm-end',
        assetId: 'shot-b',
        start: 11.0,
        duration: 4.0,
        locked: false,
        keepAudio: true,
        sceneKind: 'macro-ring',
        title: '手机实拍：指尖佩戴尺寸对比收尾',
        subtitle: '【真人原声】下期接着把剩下 39 条飞线全部打通去打样',
      },
    ]
  }

  function makeOutlineSlotClips() {
    const base = makeShort60Clips()
    return [
      base[0],
      base[2],
      base[3],
      {
        id: 'slot-4',
        assetId: null,
        start: 0,
        duration: 6.0,
        locked: false,
        keepAudio: false,
        sceneKind: 'empty-slot',
        title: '待补画面：戒指实物佩戴与功耗实测',
        subtitle: '口播：排完主体走线后，我们来看一下环形柔性板上手的实际尺寸',
        narrationText: '排完主体走线后，我们来看一下环形柔性板上手的实际尺寸与净空表现。',
      },
      base[5],
    ]
  }

  const state = {
    protoState: 2,
    navExpanded: false,
    mode: 'editor', // 'start' | 'editor'
    // State 1 Start Page fields
    startPickA: true,
    startPickB: false,
    startInterceptOpen: false,
    startOutlineOpen: false,
    startIntent: '给第一次见 Studio 的人看 AI 怎么按要求画板、我怎么核对，剪掉等待',
    startOutlineText: '1. 发出继续指令，70 个元件入板确认\n2. 走线收敛飞线至 57 条\n3. 查芯片手册截图核对并如实留尾',
    startTitle: '蓝牙戒指60s演示',

    // Project state
    hasShotB: false,
    platforms: ['bilibili', 'douyin', 'wechat-video'],
    mutedCopy: true,
    exportedPackages: [
      { id: 'pkg-1', label: '成片/粗剪160s-v1/ (横竖双片+SRT)', time: '10 分钟前' },
    ],

    // Story Brief (implicit -> explicit)
    brief: {
      source: 'ai-inferred', // 'ai-inferred' | 'user-authored'
      goal: '展示 Studio 内 AI 辅助画 PCB 与人工手册核对的真实闭环，不夸大未完成项',
      chapters: [
        { id: 'ch1', title: '发出「继续」指令与 70 个元件落板确认', clips: '#1–#2' },
        { id: 'ch2', title: '自动走线收敛：未连接飞线由 96 降至 57 条', clips: '#3' },
        { id: 'ch3', title: '翻查芯片手册发图核对 + 如实保留 39 条待修项', clips: '#4–#6' },
      ],
      readings: [
        { at: 28.5, clipIndex: 0, label: '入板元件数', value: '70' },
        { at: 180.6, clipIndex: 2, label: '未连接飞线', value: '57' },
        { at: 228.0, clipIndex: 5, label: '剩余未连 / 短路', value: '39 / 6' },
      ],
    },

    // Parallel non-destructive Cut Variants
    activeVariantId: 'short60',
    variants: {
      short60: { id: 'short60', name: '精剪 60s', clips: makeShort60Clips() },
      long160: { id: 'long160', name: '粗剪 160s', clips: makeLong160Clips() },
      raw246: { id: 'raw246', name: '原片直通 246s', clips: makeRaw246Clips() },
    },
    removedFromLong: [
      {
        id: 'rem-1',
        start: 88.0,
        duration: 14.0,
        sceneKind: 'pcb-route-1',
        title: '重复 DRC 日志滚动等待',
        subtitle: '（已省略的 DRC 批量检查滚动区间）',
      },
      {
        id: 'rem-2',
        start: 138.5,
        duration: 7.5,
        sceneKind: 'pcb-57',
        title: '局部放大复查 QFN 焊盘间距',
        subtitle: '放大检查中心主控焊盘与过孔安全间距',
      },
      {
        id: 'rem-3',
        start: 235.0,
        duration: 11.0,
        sceneKind: 'pcb-end',
        title: '片尾误切无关 3D 模型窗口',
        subtitle: '（片尾误切其他窗口，建议保持剔除）',
      },
    ],

    // Stage & Playback
    aspect: '16:9', // '16:9' | '9:16'
    safeZone: false,
    rawCompare: false,
    coverTime: 52.0,
    selectedClipIndex: 2,
    playing: false,
    playheadInClip: 4.6,
    peekRemovedItem: null,

    // Direct Canvas Framing & Privacy Mask (per-asset for rec-a)
    framingScope: 'asset', // 'asset' | 'clip'
    frame: {
      box: { left: 14, top: 4, right: 99, bottom: 95 },
      split: 68,
      mask: { enabled: true, left: 69.5, top: 7.5, right: 97.5, bottom: 19.5 },
    },

    // UI Progressive Disclosure Drawers
    drawer: null, // null | 'brief' | 'framing' | 'slot'
    diffOpen: false,
    preflightOpen: false,
    privacyChecked: true,
    kokoroPlaying: false,
    anchorScope: 'clip', // 'clip' | 'all'

    // Right Agent Conversation
    messages: [
      {
        role: 'user',
        anchor: '🌐 全片 · 录屏/2026-12-22_01-47-46.mp4',
        text: '给第一次见 Studio 的人看 AI 怎么按我的要求画板、我怎么核对。剪掉等待，保留延时感，给我横竖版。',
      },
      {
        role: 'agent',
        trace: '✓ 已读取伴生事件轨 · 抽帧核实 3 处状态栏读数 · 派生「精剪 60s」',
        text: '已完成粗剪与精剪两版，当前激活「精剪 60s」（共 6 段）：\n• 保留了发出「继续」→ 70 元件入板 → 人工点保留的完整因果；\n• 核实 180.6s 飞线稳定降至 57 条后才弹出对应字幕；\n• 已自动裁掉左侧私有项目树，9:16 采用上画板 + 下同帧对话分屏。',
      },
    ],
  }

  // Offscreen canvas for crisp raw Studio frame synthesis
  const offCanvas = document.createElement('canvas')
  offCanvas.width = 960
  offCanvas.height = 420
  const offCtx = offCanvas.getContext('2d')

  let toastTimer = null
  function showToast(msg) {
    const el = document.getElementById('studioToast')
    if (!el) return
    el.textContent = msg
    el.classList.remove('hidden')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600)
  }

  function currentVariant() {
    return state.variants[state.activeVariantId] || state.variants.short60
  }

  function currentClips() {
    return currentVariant().clips
  }

  function totalDuration(clips = currentClips()) {
    return Math.round(clips.reduce((acc, c) => acc + c.duration, 0) * 10) / 10
  }

  function clipStartOffset(index, clips = currentClips()) {
    let sum = 0
    for (let i = 0; i < index && i < clips.length; i++) sum += clips[i].duration
    return Math.round(sum * 10) / 10
  }

  function globalPlayheadSeconds() {
    return Math.round((clipStartOffset(state.selectedClipIndex) + state.playheadInClip) * 10) / 10
  }

  function formatTime(sec) {
    const s = Math.max(0, Number(sec) || 0)
    const m = Math.floor(s / 60)
    const rem = (s - m * 60).toFixed(1)
    return `${String(m).padStart(2, '0')}:${rem.padStart(4, '0')}`
  }

  // Apply one of the 7 locked prototype states cleanly
  function applyProtoState(id) {
    state.protoState = id
    state.playing = false
    state.peekRemovedItem = null
    state.rawCompare = false
    clearTimeout(toastTimer)
    const toastEl = document.getElementById('studioToast')
    if (toastEl) toastEl.classList.add('hidden')
    if (id !== 3) state.brief.source = 'ai-inferred'

    if (id === 1) {
      state.mode = 'start'
      state.preflightOpen = false
      state.drawer = null
      state.diffOpen = false
    } else if (id === 2) {
      state.mode = 'editor'
      state.hasShotB = false
      state.variants.short60.clips = makeShort60Clips()
      state.activeVariantId = 'short60'
      state.selectedClipIndex = 2
      state.playheadInClip = 4.6
      state.aspect = '16:9'
      state.safeZone = false
      state.drawer = null
      state.diffOpen = false
      state.preflightOpen = false
    } else if (id === 3) {
      state.mode = 'editor'
      state.hasShotB = false
      state.variants.short60.clips = makeShort60Clips()
      state.activeVariantId = 'short60'
      state.selectedClipIndex = 0
      state.playheadInClip = 2.0
      state.aspect = '16:9'
      state.drawer = 'brief'
      state.diffOpen = false
      state.preflightOpen = false
    } else if (id === 4) {
      state.mode = 'editor'
      state.hasShotB = true
      state.variants.short60.clips = makeMultiClips()
      state.activeVariantId = 'short60'
      state.selectedClipIndex = 0
      state.playheadInClip = 1.8
      state.aspect = '9:16'
      state.safeZone = false
      state.drawer = null
      state.diffOpen = false
      state.preflightOpen = false
    } else if (id === 5) {
      state.mode = 'editor'
      state.hasShotB = false
      state.variants.short60.clips = makeShort60Clips()
      state.activeVariantId = 'short60'
      state.selectedClipIndex = 2
      state.playheadInClip = 4.6
      state.aspect = '16:9'
      state.drawer = 'framing'
      state.diffOpen = false
      state.preflightOpen = false
    } else if (id === 6) {
      state.mode = 'editor'
      state.hasShotB = false
      state.variants.short60.clips = makeShort60Clips()
      state.activeVariantId = 'short60'
      state.selectedClipIndex = 3
      state.playheadInClip = 3.2
      state.aspect = '9:16'
      state.safeZone = true
      state.drawer = null
      state.diffOpen = true
      state.preflightOpen = false
    } else if (id === 7) {
      state.mode = 'editor'
      state.hasShotB = true
      state.variants.short60.clips = makeOutlineSlotClips()
      state.activeVariantId = 'short60'
      state.selectedClipIndex = 3 // empty slot selected
      state.playheadInClip = 1.5
      state.aspect = '16:9'
      state.drawer = 'slot'
      state.diffOpen = false
      state.preflightOpen = true
    }
    renderAll()
  }

  // ==================== RENDER FUNCTIONS ====================

  function renderProtoBar() {
    const bar = document.getElementById('protoStateBar')
    bar.innerHTML = PROTO_STATES.map(
      (s) => `
      <button class="proto-state-btn ${state.protoState === s.id ? 'active' : ''}" data-proto="${s.id}">
        <span class="proto-num">${s.id}</span>
        <span>${s.label.slice(2)}</span>
      </button>
    `,
    ).join('')
    bar.querySelectorAll('[data-proto]').forEach((btn) => {
      btn.addEventListener('click', () => applyProtoState(Number(btn.dataset.proto)))
    })
  }

  function renderLeftSidebar() {
    const chevron = document.getElementById('navFoldChevron')
    const title = document.getElementById('navFoldTitle')
    const actionText = document.getElementById('navFoldActionText')
    const foldBtn = document.getElementById('btnFoldNav')
    const grid = document.getElementById('navGrid')

    foldBtn.setAttribute('aria-expanded', String(state.navExpanded))
    if (state.navExpanded) {
      chevron.textContent = '▾'
      title.textContent = ''
      actionText.textContent = '收起导航'
      grid.classList.remove('hidden')
    } else {
      chevron.textContent = '▸'
      title.textContent = '视频创作'
      actionText.textContent = '展开导航'
      grid.classList.add('hidden')
    }

    grid.innerHTML = NAV_ITEMS.map(
      (item) => `
      <button class="nav-cell ${item.active ? 'active' : ''}" data-nav="${item.id}">
        <span style="font-size:14px;line-height:1.1;">${item.icon}</span>
        <span>${item.label}</span>
      </button>
    `,
    ).join('')

    const scroll = document.getElementById('sidebarScroll')
    const isStart = state.mode === 'start'
    const activeClip = currentClips()[state.selectedClipIndex]
    const activeAssetId = activeClip?.assetId

    const assetList = isStart
      ? [
          ...(state.startPickA ? [BASE_ASSETS['rec-a']] : []),
          ...(state.startPickB ? [BASE_ASSETS['shot-b']] : []),
        ]
      : [BASE_ASSETS['rec-a'], ...(state.hasShotB ? [BASE_ASSETS['shot-b']] : [])]

    scroll.innerHTML = `
      <div class="project-switcher-row">
        <select id="sidebarProjectSelect" aria-label="切换视频工程">
          <option value="new" ${isStart ? 'selected' : ''}>新建视频工程 · 草稿</option>
          <option value="ring" ${!isStart ? 'selected' : ''}>${state.startTitle} · 视频/${state.startTitle}</option>
        </select>
        <button id="btnSidebarNew" title="新建视频创作">＋ 新建</button>
      </div>
      ${
        isStart
          ? `<div style="font-size:11px;color:var(--text-muted);">草稿 · 确认开始前不创建磁盘目录</div>`
          : `<div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--text-secondary);">
               <span>📁 视频/${state.startTitle}</span>
               <button class="micro-btn" id="btnOpenDir">看目录</button>
             </div>`
      }

      <div class="rail-section">
        <div class="rail-title">
          <span>输入素材 (${assetList.length})</span>
          <button class="micro-btn" id="btnToggleShotB">${
            (isStart ? state.startPickB : state.hasShotB) ? '已含实拍 B ✓' : '＋ 追加实拍 B'
          }</button>
        </div>
        ${
          assetList.length === 0
            ? `<div style="font-size:11px;color:var(--text-muted);">尚未选择素材，可在右侧勾选或从大纲起步</div>`
            : assetList
                .map(
                  (a) => `
          <div class="asset-item ${!isStart && activeAssetId === a.id ? 'active-asset' : ''}">
            <span class="asset-badge ${a.badgeClass}">${a.badge}</span>
            <div class="asset-meta">
              <div class="asset-name" title="${a.relPath}">${a.name}</div>
              <div class="asset-sub">${a.meta}</div>
            </div>
            <button class="micro-btn" data-cite="${a.relPath}" title="引用该素材到右侧对话">@</button>
          </div>
        `,
                )
                .join('')
        }
      </div>

      ${
        !isStart
          ? `
      <div class="rail-section">
        <div class="rail-title">
          <span>并列剪辑版本（无损切换）</span>
          <button class="micro-btn" id="btnToggleDiff">${state.diffOpen ? '收起对照' : '删减对照'}</button>
        </div>
        ${Object.values(state.variants)
          .map((v) => {
            const dur = totalDuration(v.clips)
            const lockedCount = v.clips.filter((c) => c.locked).length
            const isAct = state.activeVariantId === v.id
            return `
            <button class="variant-item ${isAct ? 'active' : ''}" data-variant="${v.id}">
              <div class="variant-left">
                <span class="radio-dot"></span>
                <div>
                  <div style="font-weight:600;font-size:11.5px;">${v.name}</div>
                  <div style="font-size:10px;color:var(--text-muted);">${v.clips.length} 段 · 实长 ${dur}s ${
                    lockedCount ? `· 🔒${lockedCount}` : ''
                  }</div>
                </div>
              </div>
              <span style="font-size:10px;color:${isAct ? '#93c5fd' : 'var(--text-muted)'};">${
                isAct ? '当前' : '切换'
              }</span>
            </button>
          `
          })
          .join('')}
      </div>
      `
          : ''
      }

      <div class="rail-section">
        <div class="rail-title"><span>发布平台与画幅</span></div>
        <div class="target-grid">
          ${[
            ['bilibili', 'B 站', '16:9'],
            ['douyin', '抖音', '9:16'],
            ['wechat-video', '视频号', '9:16'],
          ]
            .map(([id, name, ratio]) => {
              const on = state.platforms.includes(id)
              return `
              <button class="target-pill" aria-pressed="${on}" data-platform="${id}">
                <span>${name}</span>
                <small>${ratio}</small>
              </button>
            `
            })
            .join('')}
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-secondary);cursor:pointer;margin-top:2px;">
          <input type="checkbox" id="chkMutedCopy" ${state.mutedCopy ? 'checked' : ''} />
          <span>同时导出无声版（便于手机端配平台音乐）</span>
        </label>
      </div>

      ${
        !isStart
          ? `
      <div class="rail-section">
        <div class="rail-title"><span>成片与交付 (${state.exportedPackages.length})</span></div>
        ${state.exportedPackages
          .map(
            (pkg) => `
          <div class="deliverable-box">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">✓ ${pkg.label}</span>
            <span style="font-size:10px;opacity:0.8;flex-shrink:0;">${pkg.time}</span>
          </div>
        `,
          )
          .join('')}
      </div>
      `
          : ''
      }
    `

    document.getElementById('sidebarProjectSelect').addEventListener('change', (e) => {
      if (e.target.value === 'new') applyProtoState(1)
      else applyProtoState(2)
    })
    document.getElementById('btnSidebarNew').addEventListener('click', () => applyProtoState(1))
    const openDirBtn = document.getElementById('btnOpenDir')
    if (openDirBtn) {
      openDirBtn.addEventListener('click', () =>
        showToast(`工程目录：蓝牙戒指项目/视频/${state.startTitle}/video-project.json`),
      )
    }
    document.getElementById('btnToggleShotB').addEventListener('click', () => {
      if (state.mode === 'start') {
        state.startPickB = !state.startPickB
        renderAll()
      } else {
        state.hasShotB = !state.hasShotB
        if (state.hasShotB) {
          state.variants.short60.clips = makeMultiClips()
          state.selectedClipIndex = 0
          state.playheadInClip = 1.5
          showToast('已追加「实拍 B」并自动启用跨素材色标与独立竖屏构图')
        } else {
          state.variants.short60.clips = makeShort60Clips()
          state.selectedClipIndex = 0
          state.playheadInClip = 1.0
          showToast('已移除「实拍 B」，恢复单视频简洁视图')
        }
        renderAll()
      }
    })

    scroll.querySelectorAll('[data-cite]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById('agentInput')
        input.value = `@${btn.dataset.cite} ${input.value}`.trim() + ' '
        input.focus()
        showToast(`已将 ${btn.dataset.cite} 引用到右侧对话`)
      })
    })

    scroll.querySelectorAll('[data-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeVariantId = btn.dataset.variant
        state.selectedClipIndex = 0
        state.playheadInClip = 0.5
        state.peekRemovedItem = null
        showToast(`已无损切换至「${currentVariant().name}」，原版本完整保留`)
        renderAll()
      })
    })

    const btnDiff = document.getElementById('btnToggleDiff')
    if (btnDiff) {
      btnDiff.addEventListener('click', () => {
        state.activeVariantId = 'short60'
        state.diffOpen = !state.diffOpen
        renderAll()
      })
    }

    scroll.querySelectorAll('[data-platform]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.platform
        if (state.platforms.includes(p)) {
          if (state.platforms.length > 1) state.platforms = state.platforms.filter((x) => x !== p)
        } else {
          state.platforms = [...state.platforms, p]
        }
        renderAll()
      })
    })

    document.getElementById('chkMutedCopy').addEventListener('change', (e) => {
      state.mutedCopy = e.target.checked
    })
  }

  function renderStartView() {
    const startEl = document.getElementById('startView')
    const editorEl = document.getElementById('editorView')
    document.getElementById('wbTabTitle').textContent =
      state.mode === 'start' ? '新建视频创作' : state.startTitle

    if (state.mode !== 'start') {
      startEl.classList.add('hidden')
      editorEl.classList.remove('hidden')
      return
    }
    startEl.classList.remove('hidden')
    editorEl.classList.add('hidden')

    const count = (state.startPickA ? 1 : 0) + (state.startPickB ? 1 : 0)

    startEl.innerHTML = `
      <div class="start-container">
        <div class="start-hero">
          <h1>新建或打开视频创作</h1>
          <span style="font-size:11.5px;color:var(--text-muted);">同一工作台内核 · 按手头现有材料轻量起步，中途可随时加素材或展开大纲</span>
        </div>

        <div class="start-grid">
          <!-- 卡片 A：有一条或多条现成视频 -->
          <div class="start-card primary-card">
            <h2>
              <span>🎬 从现有视频加工（支持单条或多条混排）</span>
              <button class="micro-btn" id="btnSimulateExportPick" style="color:#fcd34d;border-color:rgba(245,158,11,0.4);">
                ⚠ 演练误选「成片/」拦截
              </button>
            </h2>

            ${
              state.startInterceptOpen
                ? `
            <div class="intercept-banner" role="alert">
              <div><strong>已拦截套娃导入：</strong><code>视频/蓝牙戒指初版/成片/v1-16x9.mp4</code> 是 Studio 导出的成片（已烧录字幕与画幅裁切），二次导入会导致双层叠字与画质受损。</div>
              <div style="display:flex;gap:6px;">
                <button class="btn-primary" id="btnOpenOriginalProj" style="padding:3px 9px;font-size:11px;">直接打开原工程继续改</button>
                <button id="btnDismissIntercept" style="padding:3px 9px;font-size:11px;">取消选择</button>
              </div>
            </div>
            `
                : ''
            }

            <div class="footage-pick-list">
              <label class="footage-option ${state.startPickA ? 'checked' : ''}">
                <input type="checkbox" id="chkStartA" ${state.startPickA ? 'checked' : ''} />
                <span class="asset-badge badge-a">A</span>
                <div style="flex:1;min-width:0;">
                  <div style="font-weight:600;">录屏/2026-12-22_01-47-46.mp4</div>
                  <div style="font-size:11px;color:var(--text-secondary);">Studio 内置录屏 · 1920×810 · 04:06 · 含伴生事件轨（项目内零复制引用）</div>
                </div>
              </label>

              <label class="footage-option ${state.startPickB ? 'checked' : ''}">
                <input type="checkbox" id="chkStartB" ${state.startPickB ? 'checked' : ''} />
                <span class="asset-badge badge-b">B</span>
                <div style="flex:1;min-width:0;">
                  <div style="font-weight:600;">素材/戒指实物微距竖拍.mp4</div>
                  <div style="font-size:11px;color:var(--text-secondary);">手机竖拍实物 · 1080×1920 · 00:18 · 含真人原声（勾选即进入多视频联合编排）</div>
                </div>
              </label>
            </div>

            <div class="mode-hint-bar">
              <span>${
                count === 0
                  ? '请至少勾选 1 条视频，或从右侧文稿/大纲起步'
                  : count === 1
                    ? '✦ 当前：单视频直剪（无需先写大纲，AI 自动看片提炼叙事主线与关键读数）'
                    : '✦ 当前：多视频联合加工（已选 2 条异构视频，自动启用素材源色标与独立取景构图）'
              }</span>
            </div>

            <label style="display:flex;flex-direction:column;gap:4px;">
              <span style="font-size:11px;color:var(--text-secondary);">想让观众看懂什么？（选填，不填则由 AI 看完视频总结）</span>
              <input type="text" id="inpStartIntent" value="${state.startIntent}" />
            </label>

            <div>
              <button class="btn-ghost" id="btnToggleStartOutline" style="padding:3px 6px;font-size:11px;">
                ${state.startOutlineOpen ? '▾ 收起显式章节大纲（选填）' : '▸ 已有明确章节安排？按需展开填写大纲（选填）'}
              </button>
              ${
                state.startOutlineOpen
                  ? `<textarea id="inpStartOutline" rows="3" style="width:100%;margin-top:5px;">${state.startOutlineText}</textarea>`
                  : ''
              }
            </div>

            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px;border-top:1px solid var(--border);">
              <div style="font-size:11px;color:var(--text-muted);">
                工程目录：<span class="mono" style="color:var(--text-secondary);">蓝牙戒指项目/视频/${state.startTitle}/</span>
              </div>
              <button class="btn-primary" id="btnStartCreateFootage" ${count === 0 ? 'disabled' : ''} style="padding:7px 14px;">
                创建并进入工作台 →
              </button>
            </div>
          </div>

          <!-- 卡片 B：还没有视频，从想法/大纲/稿件起步 -->
          <div class="start-card" style="justify-content:space-between;">
            <div style="display:flex;flex-direction:column;gap:9px;">
              <h2><span>✍ 从零大纲或 Markdown 稿件起步</span></h2>
              <p style="margin:0;color:var(--text-secondary);font-size:11.5px;">
                手头暂时没有录屏也能先搭章节与口播稿，生成 Kokoro 本地免费配音，随后逐段嵌入录屏切片、搜素材或 AI 生成画面——<strong>进同一个工作台，不阉割取景与精剪能力</strong>。
              </p>
              <div style="padding:8px 10px;border-radius:6px;background:var(--bg-surface);border:1px solid var(--border);font-size:11px;">
                <div style="font-weight:600;margin-bottom:3px;">📄 检测到打开的文档：蓝牙戒指复盘.md</div>
                <div style="color:var(--text-muted);">可一键提炼 4 段口播分镜，保留待补画面空槽</div>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;">
              <button id="btnStartFromMd" style="width:100%;justify-content:center;padding:7px;">从「蓝牙戒指复盘.md」建大纲工程 →</button>
              <button id="btnStartFromBlankOutline" class="btn-ghost" style="width:100%;justify-content:center;border:1px dashed var(--border-strong);">直接写几行大纲建空槽工程 →</button>
            </div>
          </div>
        </div>

        <div>
          <div style="font-size:11.5px;font-weight:600;color:var(--text-secondary);margin-bottom:7px;">打开已有视频工程</div>
          <div class="recent-list">
            <button class="recent-item" id="btnOpenExisting1">
              <div>
                <div style="font-weight:600;">蓝牙戒指 60s 演示</div>
                <div style="font-size:10.5px;color:var(--text-muted);">视频/蓝牙戒指60s演示 · 3 个并列版本（精剪60s / 粗剪160s / 原片）</div>
              </div>
              <span style="color:var(--accent-text);font-size:11px;">继续编辑 →</span>
            </button>
            <button class="recent-item" id="btnOpenExisting2">
              <div>
                <div style="font-weight:600;">nRF52840 天线净空核查实录</div>
                <div style="font-size:10.5px;color:var(--text-muted);">视频/天线净空核查 · 含录屏 + 手机实拍混排</div>
              </div>
              <span style="color:var(--accent-text);font-size:11px;">继续编辑 →</span>
            </button>
          </div>
        </div>
      </div>
    `

    document.getElementById('chkStartA').addEventListener('change', (e) => {
      state.startPickA = e.target.checked
      renderAll()
    })
    document.getElementById('chkStartB').addEventListener('change', (e) => {
      state.startPickB = e.target.checked
      renderAll()
    })
    document.getElementById('btnSimulateExportPick').addEventListener('click', () => {
      state.startInterceptOpen = !state.startInterceptOpen
      renderStartView()
    })
    const btnOpenOrig = document.getElementById('btnOpenOriginalProj')
    if (btnOpenOrig) {
      btnOpenOrig.addEventListener('click', () => {
        state.startInterceptOpen = false
        applyProtoState(2)
        showToast('已直接打开原工程「蓝牙戒指60s演示」，避免成片二次压制')
      })
    }
    const btnDismiss = document.getElementById('btnDismissIntercept')
    if (btnDismiss) {
      btnDismiss.addEventListener('click', () => {
        state.startInterceptOpen = false
        renderStartView()
      })
    }
    document.getElementById('inpStartIntent').addEventListener('input', (e) => {
      state.startIntent = e.target.value
    })
    document.getElementById('btnToggleStartOutline').addEventListener('click', () => {
      state.startOutlineOpen = !state.startOutlineOpen
      renderStartView()
    })
    const outArea = document.getElementById('inpStartOutline')
    if (outArea) {
      outArea.addEventListener('input', (e) => {
        state.startOutlineText = e.target.value
      })
    }
    document.getElementById('btnStartCreateFootage').addEventListener('click', () => {
      if (state.startOutlineOpen && state.startOutlineText.trim()) {
        state.brief.source = 'user-authored'
      }
      if (state.startPickA && state.startPickB) {
        applyProtoState(4)
        showToast('已创建多视频联合工程，自动按素材匹配取景')
      } else {
        applyProtoState(2)
        showToast('已创建工程并加载 AI 初剪与隐式理解底座')
      }
    })
    document.getElementById('btnStartFromMd').addEventListener('click', () => {
      applyProtoState(7)
      state.preflightOpen = false
      renderAll()
      showToast('已从 Markdown 提炼章节并进入统一工作台（待补画面槽已标出）')
    })
    document.getElementById('btnStartFromBlankOutline').addEventListener('click', () => {
      applyProtoState(7)
      state.preflightOpen = false
      renderAll()
    })
    document.getElementById('btnOpenExisting1').addEventListener('click', () => applyProtoState(2))
    document.getElementById('btnOpenExisting2').addEventListener('click', () => applyProtoState(4))
  }

  function renderEditorHeader() {
    const header = document.getElementById('editorHeader')
    const clips = currentClips()
    const total = totalDuration(clips)
    const isAuthored = state.brief.source === 'user-authored'
    const summaryTitles = state.brief.chapters.map((c) => c.title.slice(0, 8)).join(' → ')
    const hasVoiceClip = clips.some((c) => c.keepAudio)

    header.innerHTML = `
      <div class="eh-left">
        <strong style="font-size:13px;">${state.startTitle}</strong>
        <span class="mono" style="font-size:11px;padding:2px 7px;border-radius:4px;background:var(--bg-surface);color:var(--text-secondary);">
          ${currentVariant().name} · ${total.toFixed(1)}s (${clips.length}段)
        </span>
      </div>

      <button class="brief-capsule ${isAuthored ? 'authored' : ''}" id="btnToggleBriefDrawer" title="点击查看或编辑 AI 归纳的剪辑理解与章节大纲">
        <span>${isAuthored ? '✓ 已确认大纲' : '✦ AI 理解主线'}：</span>
        <span class="brief-text">${summaryTitles}（${state.brief.chapters.length} 幕）</span>
        <span>${state.drawer === 'brief' ? '▴' : '▾'}</span>
      </button>

      <div class="eh-right">
        <span style="font-size:11px;color:var(--text-secondary);padding:3px 7px;border-radius:5px;background:var(--bg-surface);border:1px solid var(--border);" title="有真人原声或口播时自动压低背景配乐 -12dB">
          🎵 轻拨弦${hasVoiceClip ? ' (人声段自动压低)' : ' · 尾音淡出'}
        </span>
        <button id="btnSaveProj" class="btn-ghost" style="border:1px solid var(--border);">✓ 已保存</button>
        <button class="btn-primary" id="btnOpenPreflight">导出发布包</button>
      </div>
    `

    document.getElementById('btnToggleBriefDrawer').addEventListener('click', () => {
      state.drawer = state.drawer === 'brief' ? null : 'brief'
      renderAll()
    })
    document.getElementById('btnSaveProj').addEventListener('click', () => {
      showToast('工程修订已原子保存至 video-project.json')
    })
    document.getElementById('btnOpenPreflight').addEventListener('click', () => {
      state.preflightOpen = !state.preflightOpen
      renderPreflightPopover()
    })
  }

  function renderDiffBanner() {
    const el = document.getElementById('diffBanner')
    if (!state.diffOpen || state.activeVariantId !== 'short60') {
      el.classList.add('hidden')
      return
    }
    el.classList.remove('hidden')

    const shortDur = totalDuration(state.variants.short60.clips)
    const longDur = totalDuration(state.variants.long160.clips)
    const saved = Math.max(0, Math.round((longDur - shortDur) * 10) / 10)
    const lockedCount = state.variants.short60.clips.filter((c) => c.locked).length

    el.innerHTML = `
      <div class="diff-top">
        <div>
          <strong style="color:#93c5fd;">⇄ 版本删减对照：</strong>
          <span>「精剪」相比「粗剪 ${longDur}s」净省 <strong class="mono">${saved}s</strong> · 完整保留 ${lockedCount} 段 🔒 锁定操作 · 尚有 ${state.removedFromLong.length} 段被省区间可预览或补回</span>
        </div>
        <button class="micro-btn" id="btnCloseDiff">收起 ×</button>
      </div>
      <div class="removed-chips">
        ${
          state.removedFromLong.length === 0
            ? `<span style="font-size:11px;color:var(--text-muted);">所有可选删减段均已补回当前时间线</span>`
            : state.removedFromLong
                .map(
                  (item) => `
          <div class="removed-chip">
            <span class="mono" style="color:#fcd34d;">原片 ${item.start}s (${item.duration}s)</span>
            <span>${item.title}</span>
            <button class="micro-btn" data-peek="${item.id}">预览</button>
            <button class="micro-btn" style="color:#93c5fd;border-color:rgba(59,130,246,0.45);" data-restore="${item.id}">＋ 补回本段</button>
          </div>
        `,
                )
                .join('')
        }
      </div>
    `

    document.getElementById('btnCloseDiff').addEventListener('click', () => {
      state.diffOpen = false
      state.peekRemovedItem = null
      renderAll()
    })

    el.querySelectorAll('[data-peek]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = state.removedFromLong.find((x) => x.id === btn.dataset.peek)
        state.peekRemovedItem = found || null
        drawStageCanvas()
        showToast(`正在预览被删减的原片区间：${found.start}s（${found.title}）`)
      })
    })

    el.querySelectorAll('[data-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = state.removedFromLong.findIndex((x) => x.id === btn.dataset.restore)
        if (idx === -1) return
        const [restored] = state.removedFromLong.splice(idx, 1)
        state.peekRemovedItem = null
        const clips = state.variants.short60.clips
        const insertAt = Math.min(clips.length, 2)
        clips.splice(insertAt, 0, {
          id: 'restored-' + restored.id,
          assetId: 'rec-a',
          start: restored.start,
          duration: restored.duration,
          locked: false,
          keepAudio: false,
          sceneKind: restored.sceneKind,
          title: restored.title + '（已补回）',
          subtitle: restored.subtitle,
        })
        state.selectedClipIndex = insertAt
        state.playheadInClip = 1.0
        showToast(`已补回「${restored.title}」，精剪版总时长更新为 ${totalDuration(clips)}s`)
        renderAll()
      })
    })
  }

  function renderStageToolbar() {
    const bar = document.getElementById('stageToolbar')
    const clip = currentClips()[state.selectedClipIndex]
    const isFraming = state.drawer === 'framing'
    const isShotB = clip?.assetId === 'shot-b'

    bar.innerHTML = `
      <div class="stage-group">
        <button aria-pressed="${state.aspect === '16:9' && !isFraming}" id="btnAspect169">横屏 16:9</button>
        <button aria-pressed="${state.aspect === '9:16' && !isFraming}" id="btnAspect916">竖屏 9:16</button>
        ${
          state.aspect === '9:16' && !isFraming
            ? `<button aria-pressed="${state.safeZone}" id="btnSafeZone">📱 手机控件安全区</button>`
            : ''
        }
        <button aria-pressed="${state.rawCompare}" id="btnRawCompare">👁 原片同帧对照</button>
      </div>

      <div class="stage-group">
        <button aria-pressed="${isFraming}" id="btnToggleFraming" ${isShotB || !clip?.assetId ? 'disabled title="当前素材采用原生竖屏自适应构图"' : ''}>
          ⬚ ${isFraming ? '退出画布取景' : '画布取景与遮挡'}
        </button>
        <button id="btnSetCover" title="将当前播放帧设为横竖屏导出封面">
          🖼 封面 · <span class="mono">${state.coverTime.toFixed(1)}s</span>
        </button>
      </div>
    `

    document.getElementById('btnAspect169').addEventListener('click', () => {
      state.aspect = '16:9'
      if (state.drawer === 'framing') state.drawer = null
      renderAll()
    })
    document.getElementById('btnAspect916').addEventListener('click', () => {
      state.aspect = '9:16'
      if (state.drawer === 'framing') state.drawer = null
      renderAll()
    })
    const safeBtn = document.getElementById('btnSafeZone')
    if (safeBtn) {
      safeBtn.addEventListener('click', () => {
        state.safeZone = !state.safeZone
        renderAll()
      })
    }
    document.getElementById('btnRawCompare').addEventListener('click', () => {
      state.rawCompare = !state.rawCompare
      renderStageToolbar()
      drawStageCanvas()
    })
    document.getElementById('btnToggleFraming').addEventListener('click', () => {
      state.drawer = state.drawer === 'framing' ? null : 'framing'
      renderAll()
    })
    document.getElementById('btnSetCover').addEventListener('click', () => {
      state.coverTime = globalPlayheadSeconds()
      showToast(`已将成片 ${state.coverTime.toFixed(1)}s 设为横竖双版封面帧`)
      renderStageToolbar()
    })
  }

  function renderTimelineZone() {
    const zone = document.getElementById('timelineZone')
    const clips = currentClips()
    const total = Math.max(0.1, totalDuration(clips))
    const currentGlobal = Math.min(total, globalPlayheadSeconds())
    const pct = Math.min(100, (currentGlobal / total) * 100)
    const showMultiBadges = state.hasShotB || clips.some((c) => c.assetId !== 'rec-a')

    let acc = 0
    const segDividers = clips
      .map((c) => {
        acc += c.duration
        const leftPct = (acc / total) * 100
        return leftPct < 99.5
          ? `<div class="global-track-seg" style="left:0;width:${leftPct}%;"></div>`
          : ''
      })
      .join('')

    zone.innerHTML = `
      <div class="scrubber-row">
        <button class="play-btn ${state.playing ? 'btn-active' : ''}" id="btnPlayToggle">
          ${state.playing ? '⏸ 暂停' : '▶ 播放'}
        </button>
        <span class="mono" id="scrubberTimeText" style="font-size:11px;color:var(--text-secondary);min-width:92px;">
          ${formatTime(currentGlobal)} / ${formatTime(total)}
        </span>
        <div class="global-track" id="globalTrack" title="点击任意位置跨片段连续定位播放">
          <div class="global-track-fill" id="globalTrackFill" style="width:${pct}%;"></div>
          ${segDividers}
          <div class="global-playhead" id="globalPlayhead" style="left:${pct}%;"></div>
        </div>
        <span id="scrubberSourceText" style="font-size:10.5px;color:var(--text-muted);">
          ${clips[state.selectedClipIndex]?.assetId ? `原片 ${(clips[state.selectedClipIndex].start + state.playheadInClip).toFixed(1)}s` : '待配画面槽'}
        </span>
      </div>

      <div class="clips-strip" id="clipsStrip">
        ${clips
          .map((c, idx) => {
            const sel = idx === state.selectedClipIndex
            const asset = c.assetId ? BASE_ASSETS[c.assetId] : null
            const gapHtml =
              c.gapAfter && !showMultiBadges
                ? `<button class="gap-pill" data-gap="${idx}" title="已剪除 ${c.gapAfter.range}：${c.gapAfter.reason}（点击补回 2s 留白）">⋯ 略${c.gapAfter.seconds}s</button>`
                : ''
            return `
            <div class="clip-card ${sel ? 'selected' : ''} ${!c.assetId ? 'empty-slot' : ''}" data-clip-idx="${idx}">
              <div class="clip-top">
                <div class="clip-badges">
                  <strong class="mono">#${idx + 1}</strong>
                  <span class="mono" style="color:var(--text-secondary);">${c.duration.toFixed(1)}s</span>
                  ${
                    showMultiBadges
                      ? asset
                        ? `<span class="mini-tag ${asset.tagClass}">${asset.shortTag}</span>`
                        : `<span class="mini-tag tag-warn">待补画面</span>`
                      : ''
                  }
                  ${c.warnReview ? `<span class="mini-tag tag-warn" title="${c.warnReview}">⚠ 切屏</span>` : ''}
                </div>
                <button class="micro-btn ${c.locked ? 'locked' : ''}" data-lock="${idx}" title="${c.locked ? '已锁定必留：AI 压缩时长时禁止删除' : '点击锁定保护此片段'}">
                  ${c.locked ? '🔒' : '🔓'}
                </button>
              </div>
              <div class="clip-title" title="${c.title}">${c.title}</div>
              <div class="clip-actions">
                ${
                  asset
                    ? `<button class="micro-btn" data-audio="${idx}" ${!asset.hasAudio ? 'disabled title="该录屏无源音轨"' : 'title="切换是否保留该片段真人原声（开启时自动压低配乐）"'}>
                         ${c.keepAudio ? '🔊 原声' : '🔇 静音'}
                       </button>`
                    : `<button class="micro-btn" style="color:#fcd34d;" data-fill-open="${idx}">＋ 选画面</button>`
                }
                <div style="display:flex;gap:2px;">
                  <button class="micro-btn" data-move="${idx}:-1" ${idx === 0 ? 'disabled' : ''} title="前移片段">←</button>
                  <button class="micro-btn" data-move="${idx}:1" ${idx === clips.length - 1 ? 'disabled' : ''} title="后移片段">→</button>
                </div>
              </div>
            </div>
            ${gapHtml}
          `
          })
          .join('')}
      </div>
    `

    document.getElementById('btnPlayToggle').addEventListener('click', togglePlayback)

    document.getElementById('globalTrack').addEventListener('click', (e) => {
      const rect = e.currentTarget.getBoundingClientRect()
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
      const targetSec = ratio * total
      let sum = 0
      for (let i = 0; i < clips.length; i++) {
        if (targetSec <= sum + clips[i].duration || i === clips.length - 1) {
          state.selectedClipIndex = i
          state.playheadInClip = Math.max(0, Math.min(clips[i].duration - 0.1, targetSec - sum))
          break
        }
        sum += clips[i].duration
      }
      state.peekRemovedItem = null
      if (!clips[state.selectedClipIndex].assetId) state.drawer = 'slot'
      renderAll()
    })

    zone.querySelectorAll('[data-clip-idx]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('button')) return
        const idx = Number(card.dataset.clipIdx)
        state.selectedClipIndex = idx
        state.playheadInClip = Math.min(1.5, clips[idx].duration * 0.35)
        state.peekRemovedItem = null
        if (!clips[idx].assetId) state.drawer = 'slot'
        else if (state.drawer === 'slot') state.drawer = null
        if (clips[idx].assetId === 'shot-b' && state.drawer === 'framing') state.drawer = null
        renderAll()
      })
    })

    zone.querySelectorAll('[data-lock]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const idx = Number(btn.dataset.lock)
        clips[idx].locked = !clips[idx].locked
        showToast(
          clips[idx].locked
            ? `已锁定第 #${idx + 1} 段：后续让 AI 缩短时长时将强制保留`
            : `已解锁第 #${idx + 1} 段`,
        )
        renderAll()
      })
    })

    zone.querySelectorAll('[data-audio]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const idx = Number(btn.dataset.audio)
        clips[idx].keepAudio = !clips[idx].keepAudio
        showToast(
          clips[idx].keepAudio
            ? `第 #${idx + 1} 段已开启原声，该区间背景音乐将自动压低 -12dB`
            : `第 #${idx + 1} 段原声已静音`,
        )
        renderAll()
      })
    })

    zone.querySelectorAll('[data-move]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const [idxStr, dirStr] = btn.dataset.move.split(':')
        const idx = Number(idxStr)
        const to = idx + Number(dirStr)
        if (to < 0 || to >= clips.length) return
        const [moved] = clips.splice(idx, 1)
        clips.splice(to, 0, moved)
        state.selectedClipIndex = to
        showToast(`已将片段调整至第 #${to + 1} 位`)
        renderAll()
      })
    })

    zone.querySelectorAll('[data-gap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.gap)
        const gap = clips[idx].gapAfter
        if (!gap || gap.seconds <= 2) return
        clips[idx].duration = Math.round((clips[idx].duration + 2) * 10) / 10
        gap.seconds = Math.round((gap.seconds - 2) * 10) / 10
        showToast(`已从略去等待区向后补回 2.0s 操作留白（原 ${gap.range}）`)
        renderAll()
      })
    })

    zone.querySelectorAll('[data-fill-open]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        state.selectedClipIndex = Number(btn.dataset.fillOpen)
        state.drawer = 'slot'
        renderAll()
      })
    })
  }

  function renderBottomDrawer() {
    const drawer = document.getElementById('bottomDrawer')
    if (!state.drawer) {
      drawer.classList.add('hidden')
      drawer.innerHTML = ''
      return
    }
    drawer.classList.remove('hidden')

    if (state.drawer === 'brief') {
      const isAuthored = state.brief.source === 'user-authored'
      drawer.innerHTML = `
        <div class="drawer-header">
          <div class="drawer-title">
            <span>📋 工程理解底座与章节大纲</span>
            <span id="briefSourceBadge" class="mini-tag ${isAuthored ? 'tag-b' : 'tag-a'}" style="padding:2px 7px;font-size:10.5px;">
              ${isAuthored ? '✓ 用户已确认大纲（显式结构约束）' : '✦ AI 看片自动归纳（持久化于工程，跨会话不失忆）'}
            </span>
          </div>
          <div style="display:flex;gap:6px;">
            <button id="btnAddChapter">＋ 新增章节</button>
            <button class="btn-primary" id="btnRecutByBrief">✦ 按此主线重选段</button>
            <button class="btn-ghost" id="btnCloseDrawer">收起 ×</button>
          </div>
        </div>

        <div class="chapters-grid">
          <div class="chapter-list">
            ${state.brief.chapters
              .map(
                (ch, i) => `
              <div class="chapter-row">
                <span class="mono" style="color:var(--text-muted);font-size:11px;">0${i + 1}</span>
                <input type="text" data-ch-input="${i}" value="${ch.title}" aria-label="章节 ${i + 1}" />
                <span style="font-size:10.5px;color:var(--text-muted);">${ch.clips}</span>
                <button class="micro-btn" data-ch-move="${i}:-1" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button class="micro-btn" data-ch-move="${i}:1" ${i === state.brief.chapters.length - 1 ? 'disabled' : ''}>↓</button>
              </div>
            `,
              )
              .join('')}
          </div>

          <div class="readings-box">
            <div style="font-size:11px;font-weight:600;color:var(--text-secondary);">
              🔍 已核实原片关键读数账本（点击跳回证据帧）
            </div>
            ${state.brief.readings
              .map(
                (r, idx) => `
              <div class="reading-chip">
                <span>${r.label}：<strong class="mono" style="color:#93c5fd;">${r.value}</strong></span>
                <button class="micro-btn mono" data-jump-reading="${idx}">原片 ${r.at}s →</button>
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
      `

      drawer.querySelectorAll('[data-ch-input]').forEach((inp) => {
        inp.addEventListener('input', (e) => {
          const i = Number(inp.dataset.chInput)
          state.brief.chapters[i].title = e.target.value
          if (state.brief.source !== 'user-authored') {
            state.brief.source = 'user-authored'
            renderEditorHeader()
            const badgeEl = document.getElementById('briefSourceBadge')
            if (badgeEl) {
              badgeEl.className = 'mini-tag tag-b'
              badgeEl.textContent = '✓ 用户已确认大纲（显式结构约束）'
            }
          }
        })
      })

      drawer.querySelectorAll('[data-ch-move]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const [iStr, dStr] = btn.dataset.chMove.split(':')
          const i = Number(iStr)
          const to = i + Number(dStr)
          const arr = state.brief.chapters
          ;[arr[i], arr[to]] = [arr[to], arr[i]]
          state.brief.source = 'user-authored'
          showToast('已调整大纲章节顺序，状态升格为「已确认大纲」')
          renderAll()
        })
      })

      document.getElementById('btnAddChapter').addEventListener('click', () => {
        state.brief.chapters.push({
          id: 'ch-' + Date.now(),
          title: '补充：实物戒指尺寸展示与打样计划',
          clips: '待选段',
        })
        state.brief.source = 'user-authored'
        showToast('已新增第 ' + state.brief.chapters.length + ' 幕，状态升格为「已确认大纲」')
        renderAll()
      })

      document.getElementById('btnRecutByBrief').addEventListener('click', () => {
        state.brief.source = 'user-authored'
        state.messages.push({
          role: 'user',
          anchor: '📋 依据已确认大纲（' + state.brief.chapters.length + ' 幕）',
          text: '请按我刚调整好的章节大纲重新匹配原片片段，保留已锁定段。',
        })
        state.messages.push({
          role: 'agent',
          trace: '✓ 已按新大纲重排时间线 · 保留 2 处锁定段与 3 项已核实读数',
          text: `已按你的 ${state.brief.chapters.length} 幕大纲更新当前剪辑版本，所有数字字幕仍严格对齐原片证据帧。`,
        })
        showToast('AI 已按确认的大纲重新对齐选段')
        renderAll()
      })

      drawer.querySelectorAll('[data-jump-reading]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const r = state.brief.readings[Number(btn.dataset.jumpReading)]
          const targetIdx = Math.min(r.clipIndex, currentClips().length - 1)
          state.selectedClipIndex = targetIdx
          state.playheadInClip = Math.min(4.6, currentClips()[targetIdx].duration - 0.2)
          showToast(`已定位至原片 ${r.at}s 证据帧：${r.label} = ${r.value}`)
          renderAll()
        })
      })
    } else if (state.drawer === 'framing') {
      const b = state.frame.box
      const m = state.frame.mask
      drawer.innerHTML = `
        <div class="drawer-header">
          <div class="drawer-title">
            <span>⬚ 画布直接拖拽取景与隐私打码</span>
            <span style="font-size:11px;font-weight:400;color:var(--text-secondary);">
              直接在上方画面拖动<span style="color:#38bdf8;">蓝框裁边 / 分屏竖线</span>与<span style="color:#fbbf24;">琥珀色隐私打码框</span>（告别盲调 8 个百分比滑块）
            </span>
          </div>
          <div style="display:flex;gap:6px;">
            <button id="btnResetFrame">恢复推荐裁边</button>
            <button aria-pressed="${m.enabled}" id="btnToggleMask">${m.enabled ? '✓ 隐私打码框已启用' : '＋ 添加隐私打码框'}</button>
            <button class="btn-primary" id="btnCloseDrawer">完成取景 ✓</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;">
          <div style="display:flex;align-items:center;gap:10px;">
            <span style="color:var(--text-secondary);">作用范围：</span>
            <label style="cursor:pointer;"><input type="radio" name="fscope" value="asset" ${state.framingScope === 'asset' ? 'checked' : ''}/> 应用到「A 录屏」全部片段（不影响 B 实拍）</label>
            <label style="cursor:pointer;"><input type="radio" name="fscope" value="clip" ${state.framingScope === 'clip' ? 'checked' : ''}/> 仅覆写当前第 #${state.selectedClipIndex + 1} 段特写</label>
          </div>
          <div class="mono" style="color:#93c5fd;">
            取景 [${b.left.toFixed(0)}%, ${b.top.toFixed(0)}% → ${b.right.toFixed(0)}%, ${b.bottom.toFixed(0)}%] · 竖屏分界 X=${state.frame.split.toFixed(0)}%
          </div>
        </div>
      `

      drawer.querySelectorAll('input[name="fscope"]').forEach((rad) => {
        rad.addEventListener('change', (e) => {
          state.framingScope = e.target.value
          showToast(
            state.framingScope === 'asset'
              ? '取景框将同步应用于「录屏 A」的所有切片'
              : `取景框仅作为第 #${state.selectedClipIndex + 1} 段的局部特写覆写`,
          )
        })
      })
      document.getElementById('btnResetFrame').addEventListener('click', () => {
        state.frame.box = { left: 14, top: 4, right: 99, bottom: 95 }
        state.frame.split = 68
        renderBottomDrawer()
        drawStageCanvas()
      })
      document.getElementById('btnToggleMask').addEventListener('click', () => {
        state.frame.mask.enabled = !state.frame.mask.enabled
        renderBottomDrawer()
        drawStageCanvas()
      })
    } else if (state.drawer === 'slot') {
      const clip = currentClips()[state.selectedClipIndex]
      drawer.innerHTML = `
        <div class="drawer-header">
          <div class="drawer-title">
            <span>🧩 填补待配画面槽 · 第 #${state.selectedClipIndex + 1} 段</span>
            <span style="font-size:11px;font-weight:400;color:var(--text-secondary);">大纲工程与实录剪辑共用同一时间线，点选任一素材即刻填入当前槽位</span>
          </div>
          <button class="btn-ghost" id="btnCloseDrawer">收起 ×</button>
        </div>
        <div class="slot-grid">
          <div class="readings-box" style="justify-content:space-between;">
            <div>
              <div style="font-size:11px;color:var(--text-secondary);margin-bottom:3px;">本段口播与本地免费配音（Kokoro TTS）</div>
              <div style="font-size:11.5px;color:var(--text-primary);">${clip?.narrationText || clip?.subtitle || '排完主体走线后，我们来看一下环形柔性板上手的实际尺寸。'}</div>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;padding-top:4px;border-top:1px solid var(--border);">
              <span style="font-size:10.5px;color:#6ee7b7;">🎙 Kokoro 本地合成 · 6.0s 音轨已对齐</span>
              <button class="micro-btn" id="btnAuditionTts">${state.kokoroPlaying ? '⏹ 停止试听' : '▶ 试听旁白'}</button>
            </div>
          </div>

          <div class="candidate-cards">
            <button class="candidate-card" data-fill-kind="shot-b">
              <strong style="color:#6ee7b7;font-size:11.5px;">📱 项目内实拍视频</strong>
              <span style="font-size:11px;">戒指实物微距竖拍.mp4</span>
              <span style="font-size:10px;color:var(--text-muted);">截取 01.5–07.5s 填入 →</span>
            </button>
            <button class="candidate-card" data-fill-kind="rec-slice">
              <strong style="color:#93c5fd;font-size:11.5px;">🖥 从录屏 A 抠取片段</strong>
              <span style="font-size:11px;">2026-12-22_01-47-46.mp4</span>
              <span style="font-size:10px;color:var(--text-muted);">取 140.0–146.0s 焊盘特写 →</span>
            </button>
            <button class="candidate-card" data-fill-kind="ai-gen">
              <strong style="color:#fcd34d;font-size:11.5px;">✦ 搜索 / 即梦 AI 生成</strong>
              <span style="font-size:11px;">智能戒指柔性电路微距</span>
              <span style="font-size:10px;color:var(--text-muted);">生成 6s 示意镜头填入 →</span>
            </button>
          </div>
        </div>
      `

      document.getElementById('btnAuditionTts').addEventListener('click', () => {
        state.kokoroPlaying = !state.kokoroPlaying
        if (state.kokoroPlaying) showToast('正在播放 Kokoro 本地离线配音（6.0s）…')
        renderBottomDrawer()
      })

      drawer.querySelectorAll('[data-fill-kind]').forEach((card) => {
        card.addEventListener('click', () => {
          const kind = card.dataset.fillKind
          const target = currentClips()[state.selectedClipIndex]
          if (!target) return
          if (kind === 'shot-b') {
            state.hasShotB = true
            target.assetId = 'shot-b'
            target.start = 1.5
            target.sceneKind = 'macro-ring'
            target.title = '已配实拍：戒指实物佩戴与尺寸实测'
          } else {
            target.assetId = 'rec-a'
            target.start = 140.0
            target.sceneKind = 'pcb-57'
            target.title =
              kind === 'rec-slice'
                ? '已配录屏切片：环形焊盘净空特写'
                : '已配生成镜头：暗调智能戒指 PCB 示意'
          }
          state.drawer = null
          showToast('已填补第 #' + (state.selectedClipIndex + 1) + ' 段画面，全片已可无缝连播与导出')
          renderAll()
        })
      })
    }

    const closeBtn = document.getElementById('btnCloseDrawer')
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        state.drawer = null
        renderAll()
      })
    }
  }

  function renderPreflightPopover() {
    const pop = document.getElementById('preflightPopover')
    if (!state.preflightOpen || state.mode === 'start') {
      pop.classList.add('hidden')
      return
    }
    pop.classList.remove('hidden')

    const clips = currentClips()
    const emptySlots = clips.filter((c) => !c.assetId).length
    const c57 = clips.find((c) => c.sceneKind === 'pcb-57')
    const checked57 = c57 ? !!c57.cueChecked : true

    pop.innerHTML = `
      <h3>
        <span>📦 导出发布包 · 交付前预检</span>
        <button class="micro-btn" id="btnClosePreflight">关闭 ×</button>
      </h3>

      <div class="pf-section">
        <div class="pf-sec-title">
          <span>1. 事实与数字字幕核对</span>
          <span style="color:${checked57 ? '#6ee7b7' : '#fcd34d'};">${checked57 ? '3/3 已核实 ✓' : '1 项待确认'}</span>
        </div>
        <div class="pf-row">
          <span>• 180.6s「未连接飞线由 96 降至 57 条」</span>
          <div style="display:flex;gap:4px;">
            <button class="micro-btn" id="btnPfJump57">定位帧</button>
            <button class="micro-btn ${checked57 ? 'locked' : ''}" id="btnPfCheck57">${checked57 ? '已核对 ✓' : '标记核对'}</button>
          </div>
        </div>
        <div class="pf-row" style="color:var(--text-secondary);">
          <span>• 28.5s「70 个元件落板」 & 228.0s「余 39 条未连」</span>
          <span style="color:#6ee7b7;">已核对 ✓</span>
        </div>
      </div>

      <div class="pf-section">
        <div class="pf-sec-title">
          <span>2. 切屏、隐私与手机安全区</span>
          <span style="color:#6ee7b7;">通过 ✓</span>
        </div>
        <div class="pf-row" style="color:var(--text-secondary);">
          <span>• 已裁除左侧私有项目树 + 局部路径马赛克遮挡</span>
          <span>已启用</span>
        </div>
        <label class="pf-row" style="cursor:pointer;">
          <span>• 211.0s 打开芯片 PDF 手册切屏无敏感信息</span>
          <input type="checkbox" id="chkPfPrivacy" ${state.privacyChecked ? 'checked' : ''} />
        </label>
      </div>

      <div class="pf-section">
        <div class="pf-sec-title">
          <span>3. 本次输出清单（成片/${currentVariant().name.replace(/\s+/g, '')}/）</span>
        </div>
        <div style="font-size:10.5px;color:var(--text-secondary);line-height:1.55;">
          • 横屏 B站 <code class="mono">16x9.mp4</code> + 竖屏 抖音/视频号 <code class="mono">9x16.mp4</code><br/>
          ${state.mutedCopy ? '• 竖屏 <code class="mono">无声版-9x16.mp4</code>（供手机端配乐）<br/>' : ''}
          • 双画幅封面 <code class="mono">cover.jpg</code> (${state.coverTime.toFixed(1)}s) + <code class="mono">字幕.srt</code> + <code class="mono">三平台配文.md</code>
        </div>
        ${
          emptySlots > 0
            ? `<div style="font-size:10.5px;color:#fcd34d;">⚠ 提示：当前仍有 ${emptySlots} 个待补画面槽，建议先在下方抽屉选画面后再导出。</div>`
            : ''
        }
      </div>

      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button id="btnPfCancel">返回微调</button>
        <button class="btn-primary" id="btnPfConfirmExport" ${emptySlots > 0 ? 'disabled' : ''}>
          确认导出发布包 (6 个文件)
        </button>
      </div>
    `

    document.getElementById('btnClosePreflight').addEventListener('click', () => {
      state.preflightOpen = false
      renderPreflightPopover()
    })
    document.getElementById('btnPfCancel').addEventListener('click', () => {
      state.preflightOpen = false
      renderPreflightPopover()
    })
    document.getElementById('btnPfJump57').addEventListener('click', () => {
      const idx = clips.findIndex((c) => c.sceneKind === 'pcb-57')
      if (idx >= 0) {
        state.selectedClipIndex = idx
        state.playheadInClip = 4.6
        renderAll()
        showToast('已跳转至原片 180.6s「飞线 57 条」证据帧')
      }
    })
    document.getElementById('btnPfCheck57').addEventListener('click', () => {
      if (c57) c57.cueChecked = !c57.cueChecked
      renderPreflightPopover()
    })
    document.getElementById('chkPfPrivacy').addEventListener('change', (e) => {
      state.privacyChecked = e.target.checked
    })
    document.getElementById('btnPfConfirmExport').addEventListener('click', () => {
      state.preflightOpen = false
      state.exportedPackages.unshift({
        id: 'pkg-' + Date.now(),
        label: `成片/${currentVariant().name.replace(/\s+/g, '')}-v2/ (横竖+无声+封面+配文)`,
        time: '刚刚',
      })
      renderAll()
      showToast('✓ 已导出完整手机发布包至 成片/ 目录！')
    })
  }

  function renderRightAgent() {
    const msgBox = document.getElementById('agentMessages')
    msgBox.innerHTML = state.messages
      .map((m) =>
        m.role === 'user'
          ? `<div class="msg-user">
               ${m.anchor ? `<span class="msg-anchor-tag">${m.anchor}</span>` : ''}
               <div>${m.text}</div>
             </div>`
          : `<div class="msg-agent">
               ${m.trace ? `<div class="tool-trace">${m.trace}</div>` : ''}
               <div style="white-space:pre-line;">${m.text}</div>
             </div>`,
      )
      .join('')
    msgBox.scrollTop = msgBox.scrollHeight

    const chipsEl = document.getElementById('agentQuickChips')
    const quickActions = [
      { label: '✦ 再压短到 45s（保锁定段）', cmd: 'shorten' },
      { label: '🔒 锁住当前段并前后多留 1.5s', cmd: 'padlock' },
      { label: '🔍 复查数字字幕与切屏隐私', cmd: 'verify' },
      { label: '📝 生成 B站/抖音/视频号配文', cmd: 'copy' },
    ]
    chipsEl.innerHTML = quickActions
      .map((q) => `<button class="quick-chip" data-qcmd="${q.cmd}">${q.label}</button>`)
      .join('')

    chipsEl.querySelectorAll('[data-qcmd]').forEach((btn) => {
      btn.addEventListener('click', () => handleQuickAgentCommand(btn.dataset.qcmd))
    })

    const anchorBtn = document.getElementById('composerAnchorPill')
    if (state.mode === 'start') {
      anchorBtn.textContent = '🌐 指向：新建视频草稿'
    } else if (state.anchorScope === 'all') {
      anchorBtn.textContent = `🌐 指向：全片（${currentVariant().name}） · 点击切回当前段`
    } else {
      const clip = currentClips()[state.selectedClipIndex]
      const gTime = formatTime(globalPlayheadSeconds())
      const srcStr = clip?.assetId ? `原片 ${(clip.start + state.playheadInClip).toFixed(1)}s` : '空槽'
      anchorBtn.textContent = `📍 指向：第 #${state.selectedClipIndex + 1} 段 · ${gTime} (${srcStr})`
    }
  }

  function handleQuickAgentCommand(cmd) {
    if (state.mode === 'start') {
      applyProtoState(2)
    }
    const clips = currentClips()
    const idx = state.selectedClipIndex
    const clip = clips[idx]
    const anchorText = document.getElementById('composerAnchorPill').textContent

    if (cmd === 'shorten') {
      state.messages.push({
        role: 'user',
        anchor: `🌐 全片（${currentVariant().name}）`,
        text: '时长还能再压短到 45 秒左右吗？保留我已经锁住的操作段。',
      })
      const fastClips = clips.filter((c, i) => c.locked || i === 2 || i === clips.length - 1)
      state.variants.fast45 = {
        id: 'fast45',
        name: '极速 42s',
        clips: fastClips.map((c) => ({ ...c })),
      }
      state.activeVariantId = 'fast45'
      state.selectedClipIndex = 0
      state.playheadInClip = 1.0
      state.messages.push({
        role: 'agent',
        trace: '✓ 已派生新并列版本「极速 42s」（原 60s 版完整保留）',
        text: '已为你派生「极速 42s」版本：100% 保留了全部 🔒 锁定段及 180.6s 飞线 57 条证据帧，省去了次要方案对比。可在左栏随时切回 60s 版对比。',
      })
      showToast('已派生新版本「极速 42s」，旧版未受覆盖')
    } else if (cmd === 'padlock' && clip) {
      clip.locked = true
      clip.duration = Math.round((clip.duration + 1.5) * 10) / 10
      state.messages.push({
        role: 'user',
        anchor: anchorText,
        text: '把当前这一段锁住，并且结尾多留 1.5 秒方便看清结果。',
      })
      state.messages.push({
        role: 'agent',
        trace: `✓ 已更新第 #${idx + 1} 段 (+1.5s, locked=true)`,
        text: `已将第 #${idx + 1} 段延长至 ${clip.duration.toFixed(1)}s 并打上 🔒 锁定保护。`,
      })
      showToast(`第 #${idx + 1} 段已锁定并延长 1.5s`)
    } else if (cmd === 'verify') {
      state.preflightOpen = true
      state.messages.push({
        role: 'user',
        anchor: '🌐 全片核验',
        text: '帮我检查所有数字字幕是否对齐原片帧，以及有没有切屏隐私风险。',
      })
      state.messages.push({
        role: 'agent',
        trace: '✓ 已完成 3 处数字读数帧校验与窗口边界扫描',
        text: '核查完毕：70 元件(28.5s)、57 飞线(180.6s)、39 未连(228.0s)均未早于画面出现；左侧项目栏已裁除。已在舞台右上角为你打开交付预检清单。',
      })
    } else if (cmd === 'copy') {
      state.messages.push({
        role: 'user',
        anchor: '🌐 全片配文',
        text: '基于已核实的画面事实生成 B站、抖音和视频号发布配文，不要夸大未解决项。',
      })
      state.messages.push({
        role: 'agent',
        trace: '✓ 已写入 平台配文.md 草稿（零未证实宣称）',
        text: '已生成三平台配文：\n• B站标题：《实录：在 Studio 里看 AI 排 70 个蓝牙戒指元件，我如何查手册核对》\n• 抖音/视频号短文案：《4 分钟画板浓缩 60 秒：飞线从 96 压到 57，最后 39 条留着下期攻坚》',
      })
    }
    renderAll()
  }

  // ==================== CANVAS RENDERING ENGINE ====================

  function drawStudioRawFrame(ctx, w, h, sourceTime, sceneKind, applyMask) {
    ctx.save()
    // Base Studio background
    ctx.fillStyle = '#14161a'
    ctx.fillRect(0, 0, w, h)

    // Top mini Studio window bar (0..4%)
    const topH = Math.round(h * 0.055)
    ctx.fillStyle = '#0e1013'
    ctx.fillRect(0, 0, w, topH)
    ctx.fillStyle = '#64748b'
    ctx.font = '600 10px -apple-system, sans-serif'
    ctx.fillText('CCLink Studio · 蓝牙戒指 PCB 复刻', 14, topH - 7)

    // 1. Left Private Project Sidebar (0 .. 14% width)
    const leftW = Math.round(w * 0.14)
    ctx.fillStyle = '#1b1d22'
    ctx.fillRect(0, topH, leftW, h - topH)
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'
    ctx.beginPath()
    ctx.moveTo(leftW, topH)
    ctx.lineTo(leftW, h)
    ctx.stroke()

    ctx.fillStyle = '#ef4444'
    ctx.font = '600 9.5px -apple-system, sans-serif'
    ctx.fillText('🔒 私有项目目录', 8, topH + 18)
    ctx.fillStyle = '#8b93a1'
    ctx.font = '9px -apple-system, sans-serif'
    const privFiles = ['▸ 医疗客户NDA方案/', '▸ 产线报价单.xlsx', '▾ 蓝牙戒指项目/', '  ring-flex.kicad_pcb', '  nRF52840_Spec.pdf']
    privFiles.forEach((f, idx) => {
      ctx.fillText(f, 8, topH + 36 + idx * 17)
    })

    // 2. Center Workspace (14% .. 68% width)
    const splitX = Math.round(w * 0.68)
    const centerW = splitX - leftW
    const statusH = 24
    const centerH = h - topH - statusH

    if (sceneKind === 'pdf') {
      // Draw nRF52840 Datasheet PDF View
      ctx.fillStyle = '#232730'
      ctx.fillRect(leftW, topH, centerW, centerH)
      const pageW = Math.round(centerW * 0.82)
      const pageH = Math.round(centerH * 0.86)
      const px = leftW + Math.round((centerW - pageW) / 2)
      const py = topH + Math.round((centerH - pageH) / 2)
      ctx.fillStyle = '#f8fafc'
      ctx.fillRect(px, py, pageW, pageH)

      ctx.fillStyle = '#0f172a'
      ctx.font = '700 12px -apple-system, sans-serif'
      ctx.fillText('nRF52840 Product Specification · Page 8: Antenna Keep-out', px + 16, py + 24)
      ctx.fillStyle = '#475569'
      ctx.font = '10px -apple-system, sans-serif'
      ctx.fillText('Table 4.2: Minimum copper clearance around 2.4GHz matching network >= 1.2mm', px + 16, py + 42)

      // Highlighted yellow annotation box
      ctx.fillStyle = 'rgba(250, 204, 21, 0.35)'
      ctx.fillRect(px + 14, py + 52, pageW - 28, 44)
      ctx.strokeStyle = '#eab308'
      ctx.strokeRect(px + 14, py + 52, pageW - 28, 44)
      ctx.fillStyle = '#1e293b'
      ctx.font = '600 10.5px -apple-system, sans-serif'
      ctx.fillText('Keep-out Zone: Inner ring arc R=8.4mm..9.6mm must remove ground pour', px + 22, py + 77)

      // Mini antenna schematic diagram inside PDF
      ctx.strokeStyle = '#2563eb'
      ctx.lineWidth = 1.6
      ctx.strokeRect(px + 24, py + 112, 130, 74)
      ctx.fillStyle = '#2563eb'
      ctx.fillText('ANT1 2.4GHz Keep-out', px + 34, py + 152)
      ctx.strokeStyle = '#ef4444'
      ctx.setLineDash([4, 3])
      ctx.strokeRect(px + 168, py + 112, 160, 74)
      ctx.setLineDash([])
      ctx.fillStyle = '#dc2626'
      ctx.fillText('截图选区 → 发送至右侧对话', px + 178, py + 152)
    } else {
      // Draw KiCad Dark PCB Canvas
      ctx.fillStyle = '#090d14'
      ctx.fillRect(leftW, topH, centerW, centerH)

      // Subtle engineering grid dots
      ctx.fillStyle = 'rgba(148, 163, 184, 0.14)'
      for (let gx = leftW + 18; gx < splitX - 10; gx += 22) {
        for (let gy = topH + 18; gy < topH + centerH - 10; gy += 22) {
          ctx.fillRect(gx, gy, 1.5, 1.5)
        }
      }

      const cx = leftW + centerW * 0.5
      const cy = topH + centerH * 0.5
      const outerR = Math.min(centerW, centerH) * 0.39
      const innerR = outerR * 0.52

      // Ring Board Edge.Cuts (Gold/Yellow ring)
      ctx.save()
      ctx.strokeStyle = '#eab308'
      ctx.lineWidth = 2.2
      ctx.beginPath()
      ctx.arc(cx, cy, outerR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(cx, cy, innerR, 0, Math.PI * 2)
      ctx.stroke()

      // Antenna Keep-out highlight on final scenes
      if (sceneKind === 'pcb-final' || sceneKind === 'pcb-end') {
        ctx.strokeStyle = '#f43f5e'
        ctx.setLineDash([5, 3])
        ctx.lineWidth = 1.8
        ctx.beginPath()
        ctx.arc(cx, cy, (outerR + innerR) / 2, -0.55, 0.55)
        ctx.stroke()
        ctx.setLineDash([])
      }

      // Center top MCU QFN package on ring top
      const mcuX = cx
      const mcuY = cy - (outerR + innerR) * 0.5
      ctx.fillStyle = '#1e293b'
      ctx.strokeStyle = '#38bdf8'
      ctx.lineWidth = 1.5
      ctx.fillRect(mcuX - 16, mcuY - 16, 32, 32)
      ctx.strokeRect(mcuX - 16, mcuY - 16, 32, 32)
      ctx.fillStyle = '#bae6fd'
      ctx.font = '700 8px monospace'
      ctx.fillText('U1 nRF', mcuX - 13, mcuY + 3)

      // 70 SMD components distributed around ring (or flying in if pcb-place)
      const progress = sceneKind === 'pcb-place' ? Math.min(1, (sourceTime - 25) / 12 + 0.45) : 1
      const compCount = 36
      for (let i = 0; i < compCount; i++) {
        const ang = (i / compCount) * Math.PI * 2
        const targetR = innerR + (outerR - innerR) * (i % 2 === 0 ? 0.34 : 0.68)
        const startR = outerR * 1.32
        const curR = startR + (targetR - startR) * Math.max(0.2, Math.min(1, progress))
        const px = cx + Math.cos(ang) * curR
        const py = cy + Math.sin(ang) * curR

        // Routed orange/green copper traces
        if (sceneKind !== 'pcb-place' || progress > 0.7) {
          ctx.strokeStyle = i % 3 === 0 ? '#10b981' : '#f97316'
          ctx.lineWidth = 1.3
          ctx.beginPath()
          ctx.moveTo(px, py)
          const nextAng = ang + 0.22
          ctx.lineTo(cx + Math.cos(nextAng) * targetR, cy + Math.sin(nextAng) * targetR)
          ctx.stroke()
        }

        // Remaining white airwires (ratsnest)
        const airwireMod = sceneKind === 'pcb-place' ? 2 : sceneKind === 'pcb-route-1' ? 3 : sceneKind === 'pcb-57' ? 4 : 6
        if (i % airwireMod === 0) {
          ctx.strokeStyle = 'rgba(241, 245, 249, 0.48)'
          ctx.lineWidth = 0.8
          ctx.beginPath()
          ctx.moveTo(px, py)
          ctx.lineTo(mcuX, mcuY)
          ctx.stroke()
        }

        // SMD Pad pair
        ctx.fillStyle = i % 4 === 0 ? '#f59e0b' : '#cbd5e1'
        ctx.fillRect(px - 3, py - 2, 6, 4)
      }
      ctx.restore()
    }

    // Bottom KiCad / Studio Inspection Readout Bar (91%..100%)
    const barY = h - statusH
    ctx.fillStyle = '#121824'
    ctx.fillRect(leftW, barY, centerW, statusH)
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)'
    ctx.strokeRect(leftW + 0.5, barY + 0.5, centerW - 1, statusH - 1)

    const airwires =
      sceneKind === 'pcb-place'
        ? 96
        : sceneKind === 'pcb-route-1'
          ? 74
          : sceneKind === 'pcb-57'
            ? 57
            : 39
    ctx.fillStyle = '#e2e8f0'
    ctx.font = '600 10.5px "SF Mono", monospace'
    ctx.fillText(
      `DRC 检查栏 | 入板元件: 70/70  |  未连接飞线: ${airwires} 条  |  短路提示: 6 处  |  t=${sourceTime.toFixed(1)}s`,
      leftW + 10,
      barY + 15,
    )

    // 3. Right Recorded Agent Panel (68% .. 100% width)
    const rightW = w - splitX
    ctx.fillStyle = '#181a20'
    ctx.fillRect(splitX, topH, rightW, h - topH)
    ctx.strokeStyle = 'rgba(255,255,255,0.1)'
    ctx.beginPath()
    ctx.moveTo(splitX, topH)
    ctx.lineTo(splitX, h)
    ctx.stroke()

    // Sensitive path row near top of right chat (target for privacy mask!)
    ctx.fillStyle = '#fca5a5'
    ctx.font = '9.5px monospace'
    ctx.fillText('env: /Users/apple/.keys/prod_token_98a1', splitX + 10, topH + 22)
    ctx.fillStyle = '#64748b'
    ctx.fillText('workspace: /Users/apple/client-nda/ring', splitX + 10, topH + 36)

    // Chat bubble 1 (User)
    ctx.fillStyle = '#25334a'
    ctx.fillRect(splitX + 14, topH + 54, rightW - 24, 34)
    ctx.fillStyle = '#dbeafe'
    ctx.font = '10px -apple-system, sans-serif'
    ctx.fillText(
      sceneKind === 'pdf' ? '已截手册第8页天线净空，按此修改' : '继续，排入 70 个元件并收敛飞线',
      splitX + 22,
      topH + 75,
    )

    // Chat bubble 2 (AI Action + Keep/Undo buttons)
    ctx.fillStyle = '#22252d'
    ctx.fillRect(splitX + 10, topH + 100, rightW - 20, 96)
    ctx.strokeStyle = 'rgba(59,130,246,0.35)'
    ctx.strokeRect(splitX + 10, topH + 100, rightW - 20, 96)
    ctx.fillStyle = '#e2e8f0'
    ctx.font = '600 10px -apple-system, sans-serif'
    ctx.fillText('Codex 电路改动待审阅：', splitX + 18, topH + 120)
    ctx.fillStyle = '#94a3b8'
    ctx.font = '9.5px -apple-system, sans-serif'
    ctx.fillText(`• 已排布 70 个封装，当前飞线 ${airwires} 条`, splitX + 18, topH + 138)
    ctx.fillText(
      sceneKind === 'pcb-end' ? '• 仍余 39 条飞线与 6 处短路待人工确认' : '• 请核对板框净空后选择保留或撤销',
      splitX + 18,
      topH + 154,
    )

    // Keep / Undo buttons inside recorded chat
    ctx.fillStyle = '#16a34a'
    ctx.fillRect(splitX + 18, topH + 166, 64, 20)
    ctx.fillStyle = '#ffffff'
    ctx.font = '600 9.5px -apple-system, sans-serif'
    ctx.fillText('✓ 保留改动', splitX + 25, topH + 180)

    ctx.fillStyle = '#334155'
    ctx.fillRect(splitX + 90, topH + 166, 48, 20)
    ctx.fillStyle = '#cbd5e1'
    ctx.fillText('撤销', splitX + 104, topH + 180)

    // Recorded bottom composer
    ctx.fillStyle = '#111318'
    ctx.fillRect(splitX + 10, h - 54, rightW - 20, 42)
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'
    ctx.strokeRect(splitX + 10, h - 54, rightW - 20, 42)
    ctx.fillStyle = '#94a3b8'
    ctx.fillText(sceneKind === 'pdf' ? '📎 已附截图: datasheet-p8.png' : '输入指令或核对意见…', splitX + 18, h - 29)

    // Apply privacy mosaic blur if enabled
    if (applyMask && state.frame.mask.enabled) {
      const m = state.frame.mask
      const mx = Math.round((m.left / 100) * w)
      const my = Math.round((m.top / 100) * h)
      const mw = Math.max(12, Math.round(((m.right - m.left) / 100) * w))
      const mh = Math.max(10, Math.round(((m.bottom - m.top) / 100) * h))
      const block = 7
      for (let py = my; py < my + mh; py += block) {
        for (let px = mx; px < mx + mw; px += block) {
          ctx.fillStyle = (px + py) % 14 === 0 ? '#334155' : '#1f2937'
          ctx.fillRect(px, py, block, block)
        }
      }
    }

    ctx.restore()
  }

  function drawHardwareMacroFrame(ctx, x, y, w, h, timeSec) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()

    // Warm studio dark desk gradient
    const grad = ctx.createRadialGradient(x + w * 0.5, y + h * 0.45, 10, x + w * 0.5, y + h * 0.5, Math.max(w, h) * 0.7)
    grad.addColorStop(0, '#2c241d')
    grad.addColorStop(0.55, '#171516')
    grad.addColorStop(1, '#0b0c0f')
    ctx.fillStyle = grad
    ctx.fillRect(x, y, w, h)

    // Bokeh background lights
    const bokeh = [
      [0.2, 0.2, 26, 'rgba(56, 189, 248, 0.14)'],
      [0.82, 0.24, 34, 'rgba(245, 158, 11, 0.16)'],
      [0.75, 0.78, 28, 'rgba(16, 185, 129, 0.13)'],
    ]
    bokeh.forEach(([bx, by, br, col]) => {
      ctx.fillStyle = col
      ctx.beginPath()
      ctx.arc(x + w * bx, y + h * by, br, 0, Math.PI * 2)
      ctx.fill()
    })

    // Matte slate pedestal
    ctx.fillStyle = '#1e2024'
    ctx.beginPath()
    ctx.ellipse(x + w * 0.5, y + h * 0.63, w * 0.36, h * 0.13, 0, 0, Math.PI * 2)
    ctx.fill()

    // Metallic & Gold Polyimide Bluetooth Smart Ring 3D perspective ellipse
    const cx = x + w * 0.5
    const cy = y + h * 0.48 + Math.sin(timeSec * 2) * 2
    const rx = Math.min(w, h) * 0.27
    const ry = rx * 0.68

    // Outer titanium shell
    ctx.strokeStyle = '#d6d3d1'
    ctx.lineWidth = 15
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, -0.12, 0, Math.PI * 2)
    ctx.stroke()

    // Inner amber/gold flexible PCB ribbon visible inside ring
    ctx.strokeStyle = '#d97706'
    ctx.lineWidth = 7
    ctx.beginPath()
    ctx.ellipse(cx, cy + 2, rx * 0.9, ry * 0.88, -0.12, 0, Math.PI * 2)
    ctx.stroke()

    // Gold sensor pads & tiny MCU die glint
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2
      const gx = cx + Math.cos(a) * rx * 0.92
      const gy = cy + Math.sin(a) * ry * 0.9
      ctx.fillStyle = '#fde047'
      ctx.fillRect(gx - 3, gy - 2, 6, 4)
    }

    // Top camera metadata tag
    ctx.fillStyle = 'rgba(0,0,0,0.55)'
    ctx.fillRect(x + 12, y + 12, 168, 22)
    ctx.fillStyle = '#6ee7b7'
    ctx.font = '600 10px -apple-system, sans-serif'
    ctx.fillText('🔊 实拍 B · 手机竖屏原声 1080×1920', x + 18, y + 27)

    ctx.restore()
  }

  function drawStageCanvas() {
    const canvas = document.getElementById('stageCanvas')
    const wrap = document.getElementById('canvasWrap')
    const badge = document.getElementById('stageBadge')
    if (!canvas || !wrap) return

    const availW = Math.max(320, wrap.clientWidth - 16)
    const availH = Math.max(200, wrap.clientHeight - 12)
    const isFraming = state.drawer === 'framing'

    let cssW, cssH
    if (isFraming || state.rawCompare) {
      // Wide source aspect ~16:7.5
      const ratio = 960 / 430
      cssW = Math.min(availW, availH * ratio)
      cssH = cssW / ratio
    } else if (state.aspect === '9:16') {
      const ratio = 9 / 16
      cssH = availH
      cssW = cssH * ratio
      if (cssW > availW) {
        cssW = availW
        cssH = cssW / ratio
      }
    } else {
      const ratio = 16 / 9
      cssW = Math.min(availW, availH * ratio)
      cssH = cssW / ratio
    }

    cssW = Math.floor(cssW)
    cssH = Math.floor(cssH)
    const dpr = window.devicePixelRatio || 2
    canvas.style.width = cssW + 'px'
    canvas.style.height = cssH + 'px'
    canvas.width = Math.round(cssW * dpr)
    canvas.height = Math.round(cssH * dpr)
    canvas.classList.toggle('framing-cursor', isFraming)

    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cssW, cssH)

    const clip = state.peekRemovedItem || currentClips()[state.selectedClipIndex] || currentClips()[0]
    const sourceTime = (clip?.start || 0) + state.playheadInClip

    // Floating contextual stage badge
    if (state.peekRemovedItem) {
      badge.textContent = `👁 正在预览已删减区间：原片 ${state.peekRemovedItem.start}s（点上方「＋ 补回本段」可恢复）`
      badge.classList.remove('hidden')
    } else if (clip?.assetId === 'shot-b' && !isFraming) {
      badge.textContent = '✓ 素材级独立构图：B 实拍采用竖屏原生自适应（不受录屏 A 分屏线切分）'
      badge.classList.remove('hidden')
    } else if (state.rawCompare) {
      badge.textContent = '👁 原片同帧对照（可见左侧未裁切的私有项目树）'
      badge.classList.remove('hidden')
    } else {
      badge.classList.add('hidden')
    }

    // Case 1: Empty Visual Slot (Outline placeholder)
    if (!clip?.assetId) {
      ctx.fillStyle = '#12141a'
      ctx.fillRect(0, 0, cssW, cssH)
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)'
      ctx.setLineDash([6, 4])
      ctx.lineWidth = 2
      ctx.strokeRect(18, 18, cssW - 36, cssH - 36)
      ctx.setLineDash([])

      ctx.fillStyle = '#fcd34d'
      ctx.font = '600 14px -apple-system, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(`🧩 ${clip?.title || '待补充画面镜头槽'}`, cssW / 2, cssH / 2 - 22)
      ctx.fillStyle = '#94a3b8'
      ctx.font = '12px -apple-system, sans-serif'
      ctx.fillText('已有口播与 Kokoro 本地配音时长 (6.0s)，在下方抽屉点选任一素材即可填入画面', cssW / 2, cssH / 2 + 6)
      ctx.fillStyle = '#e2e8f0'
      ctx.font = '12px -apple-system, sans-serif'
      ctx.fillText(`“${clip?.subtitle || ''}”`, cssW / 2, cssH / 2 + 36)
      ctx.textAlign = 'left'
      return
    }

    // Case 2: Smartphone vertical hardware footage (Shot B)
    if (clip.assetId === 'shot-b') {
      if (state.aspect === '9:16') {
        drawHardwareMacroFrame(ctx, 0, 0, cssW, cssH, sourceTime)
      } else {
        // 16:9 blurred dark pillarbox + centered vertical shot
        ctx.fillStyle = '#0d0e12'
        ctx.fillRect(0, 0, cssW, cssH)
        const vw = Math.round(cssH * (9 / 16))
        const vx = Math.round((cssW - vw) / 2)
        drawHardwareMacroFrame(ctx, vx, 0, vw, cssH, sourceTime)
        ctx.strokeStyle = 'rgba(255,255,255,0.12)'
        ctx.strokeRect(vx, 0, vw, cssH)
      }
      drawSubtitleOverlay(ctx, cssW, cssH, clip.subtitle, state.aspect === '9:16' ? 'bottom' : 'bottom')
      if (state.aspect === '9:16' && state.safeZone) drawSafeZoneOverlay(ctx, cssW, cssH)
      return
    }

    // Case 3: Studio Recording A -> first synthesize crisp raw frame onto offCanvas
    drawStudioRawFrame(offCtx, offCanvas.width, offCanvas.height, sourceTime, clip.sceneKind, !isFraming)

    if (state.rawCompare) {
      ctx.drawImage(offCanvas, 0, 0, cssW, cssH)
      return
    }

    if (isFraming) {
      // Draw raw frame, dim outside crop box, draw interactive crop/split/mask handles + mini 9:16 live preview
      drawStudioRawFrame(offCtx, offCanvas.width, offCanvas.height, sourceTime, clip.sceneKind, true)
      ctx.drawImage(offCanvas, 0, 0, cssW, cssH)

      const b = state.frame.box
      const bx = (b.left / 100) * cssW
      const by = (b.top / 100) * cssH
      const bw = ((b.right - b.left) / 100) * cssW
      const bh = ((b.bottom - b.top) / 100) * cssH
      const sx = (state.frame.split / 100) * cssW

      // Dim outside crop box
      ctx.fillStyle = 'rgba(5, 7, 11, 0.64)'
      ctx.fillRect(0, 0, cssW, by)
      ctx.fillRect(0, by + bh, cssW, cssH - (by + bh))
      ctx.fillRect(0, by, bx, bh)
      ctx.fillRect(bx + bw, by, cssW - (bx + bw), bh)

      // Label on cropped-out left sidebar
      if (bx > 42) {
        ctx.fillStyle = '#fca5a5'
        ctx.font = '600 10px -apple-system, sans-serif'
        ctx.fillText('已裁除', 8, cssH / 2)
      }

      // Cyan crop rectangle
      ctx.strokeStyle = '#38bdf8'
      ctx.lineWidth = 2
      ctx.strokeRect(bx, by, bw, bh)

      // Corner & Edge handles
      ctx.fillStyle = '#38bdf8'
      ;[
        [bx, by],
        [bx + bw, by],
        [bx, by + bh],
        [bx + bw, by + bh],
        [bx, by + bh / 2],
        [bx + bw, by + bh / 2],
      ].forEach(([hx, hy]) => {
        ctx.fillRect(hx - 4, hy - 4, 8, 8)
      })

      // Vertical split line (Workspace | Agent Chat for 9:16 top/bottom synthesis)
      ctx.strokeStyle = '#60a5fa'
      ctx.setLineDash([5, 4])
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(sx, by)
      ctx.lineTo(sx, by + bh)
      ctx.stroke()
      ctx.setLineDash([])

      ctx.fillStyle = '#1d4ed8'
      ctx.fillRect(sx - 44, by + 8, 88, 18)
      ctx.fillStyle = '#ffffff'
      ctx.font = '600 10px -apple-system, sans-serif'
      ctx.fillText(`⇄ 竖屏分界 ${state.frame.split.toFixed(0)}%`, sx - 38, by + 20)

      // Privacy mask handle
      if (state.frame.mask.enabled) {
        const m = state.frame.mask
        const mx = (m.left / 100) * cssW
        const my = (m.top / 100) * cssH
        const mw = ((m.right - m.left) / 100) * cssW
        const mh = ((m.bottom - m.top) / 100) * cssH
        ctx.strokeStyle = '#f59e0b'
        ctx.lineWidth = 1.8
        ctx.strokeRect(mx, my, mw, mh)
        ctx.fillStyle = 'rgba(120, 53, 15, 0.92)'
        ctx.fillRect(mx, my + mh + 2, 112, 15)
        ctx.fillStyle = '#fde68a'
        ctx.font = '600 9px -apple-system, sans-serif'
        ctx.fillText('▓ 隐私打码框(可拖动)', mx + 5, my + mh + 13)
      }

      // Live 9:16 Picture-in-Picture mini preview in bottom-left
      const pipW = 68
      const pipH = 120
      const pipX = 10
      const pipY = cssH - pipH - 10
      ctx.fillStyle = '#090a0f'
      ctx.fillRect(pipX, pipY, pipW, pipH)
      ctx.strokeStyle = 'rgba(56,189,248,0.7)'
      ctx.lineWidth = 1.2
      ctx.strokeRect(pipX, pipY, pipW, pipH)
      // Top half workspace, bottom half chat
      const ow = offCanvas.width
      const oh = offCanvas.height
      ctx.drawImage(
        offCanvas,
        (b.left / 100) * ow,
        (b.top / 100) * oh,
        ((state.frame.split - b.left) / 100) * ow,
        ((b.bottom - b.top) / 100) * oh,
        pipX + 2,
        pipY + 14,
        pipW - 4,
        46,
      )
      ctx.drawImage(
        offCanvas,
        (state.frame.split / 100) * ow,
        (b.top / 100) * oh,
        ((b.right - state.frame.split) / 100) * ow,
        ((b.bottom - b.top) / 100) * oh,
        pipX + 2,
        pipY + 68,
        pipW - 4,
        48,
      )
      ctx.fillStyle = '#93c5fd'
      ctx.font = '600 8.5px -apple-system, sans-serif'
      ctx.fillText('9:16 联动预览', pipX + 6, pipY + 10)
      return
    }

    // Normal output preview (16:9 or 9:16)
    const ow = offCanvas.width
    const oh = offCanvas.height
    const b = state.frame.box

    if (state.aspect === '16:9') {
      ctx.fillStyle = '#090b10'
      ctx.fillRect(0, 0, cssW, cssH)

      // Top subtle info bar
      const infoH = 26
      ctx.fillStyle = '#11151e'
      ctx.fillRect(0, 0, cssW, infoH)
      ctx.fillStyle = '#93c5fd'
      ctx.font = '600 10.5px -apple-system, sans-serif'
      ctx.fillText(`CCLink Studio 实录 · ${state.startTitle}`, 12, 17)

      // Cropped main region
      const sx = (b.left / 100) * ow
      const sy = (b.top / 100) * oh
      const sw = ((b.right - b.left) / 100) * ow
      const sh = ((b.bottom - b.top) / 100) * oh
      const subBarH = 38
      const availVideoH = cssH - infoH - subBarH
      const scale = Math.min(cssW / sw, availVideoH / sh)
      const dw = sw * scale
      const dh = sh * scale
      const dx = (cssW - dw) / 2
      const dy = infoH + (availVideoH - dh) / 2
      ctx.drawImage(offCanvas, sx, sy, sw, sh, dx, dy, dw, dh)

      drawSubtitleOverlay(ctx, cssW, cssH, clip.subtitle, 'bottom')
    } else {
      // 9:16 Synchronized Dual-Region Split (Top = Workspace, Middle = Caption Band, Bottom = Same-frame Agent Chat)
      ctx.fillStyle = '#090b10'
      ctx.fillRect(0, 0, cssW, cssH)

      const headerH = 28
      ctx.fillStyle = '#11151e'
      ctx.fillRect(0, 0, cssW, headerH)
      ctx.fillStyle = '#93c5fd'
      ctx.font = '600 10px -apple-system, sans-serif'
      ctx.fillText('蓝牙戒指 PCB · 上下同帧联动', 10, 18)

      const midBandH = 48
      const topRegionH = Math.round((cssH - headerH - midBandH) * 0.52)
      const botRegionH = cssH - headerH - midBandH - topRegionH

      // Region 1: Workspace [box.left .. split]
      const sx1 = (b.left / 100) * ow
      const sy1 = (b.top / 100) * oh
      const sw1 = Math.max(20, ((state.frame.split - b.left) / 100) * ow)
      const sh1 = ((b.bottom - b.top) / 100) * oh
      const sc1 = Math.min(cssW / sw1, topRegionH / sh1)
      ctx.drawImage(
        offCanvas,
        sx1,
        sy1,
        sw1,
        sh1,
        (cssW - sw1 * sc1) / 2,
        headerH + (topRegionH - sh1 * sc1) / 2,
        sw1 * sc1,
        sh1 * sc1,
      )

      // Middle Subtitle Band
      const midY = headerH + topRegionH
      ctx.fillStyle = '#151b28'
      ctx.fillRect(0, midY, cssW, midBandH)
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.35)'
      ctx.beginPath()
      ctx.moveTo(0, midY)
      ctx.lineTo(cssW, midY)
      ctx.moveTo(0, midY + midBandH)
      ctx.lineTo(cssW, midY + midBandH)
      ctx.stroke()

      drawWrappedText(ctx, clip.subtitle, cssW / 2, midY + 19, cssW - 20, 14, '#f8fafc', '600 10.5px -apple-system, sans-serif')

      // Region 2: Same-frame Agent Chat [split .. box.right]
      const sx2 = (state.frame.split / 100) * ow
      const sw2 = Math.max(20, ((b.right - state.frame.split) / 100) * ow)
      const sc2 = Math.min(cssW / sw2, botRegionH / sh1)
      ctx.drawImage(
        offCanvas,
        sx2,
        sy1,
        sw2,
        sh1,
        (cssW - sw2 * sc2) / 2,
        midY + midBandH + (botRegionH - sh1 * sc2) / 2,
        sw2 * sc2,
        sh1 * sc2,
      )

      if (state.safeZone) {
        drawSafeZoneOverlay(ctx, cssW, cssH)
      }
    }
  }

  function drawWrappedText(ctx, text, centerX, startY, maxW, lineH, color, font) {
    ctx.save()
    ctx.fillStyle = color
    ctx.font = font
    ctx.textAlign = 'center'
    const chars = Array.from(text || '')
    let line = ''
    const lines = []
    for (const ch of chars) {
      const test = line + ch
      if (ctx.measureText(test).width > maxW && line) {
        lines.push(line)
        line = ch
      } else {
        line = test
      }
    }
    if (line) lines.push(line)
    lines.slice(0, 2).forEach((l, i) => {
      ctx.fillText(l, centerX, startY + i * lineH)
    })
    ctx.restore()
  }

  function drawSubtitleOverlay(ctx, w, h, text, pos) {
    if (!text) return
    ctx.save()
    const isNarrow = w < 360
    const barH = isNarrow ? 44 : 34
    const y = pos === 'bottom' ? h - barH - 6 : h / 2 - barH / 2
    ctx.fillStyle = 'rgba(13, 17, 26, 0.9)'
    ctx.fillRect(10, y, w - 20, barH)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
    ctx.strokeRect(10, y, w - 20, barH)
    drawWrappedText(
      ctx,
      text,
      w / 2,
      y + (isNarrow ? 17 : 21),
      w - 32,
      14,
      '#f8fafc',
      isNarrow ? '600 10px -apple-system, sans-serif' : '600 11.5px -apple-system, sans-serif',
    )
    ctx.restore()
  }

  function drawSafeZoneOverlay(ctx, w, h) {
    ctx.save()
    // Right TikTok/Douyin action column
    const rw = 38
    ctx.fillStyle = 'rgba(244, 63, 94, 0.22)'
    ctx.fillRect(w - rw - 4, h * 0.38, rw, h * 0.42)
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.65)'
    ctx.setLineDash([3, 3])
    ctx.strokeRect(w - rw - 4, h * 0.38, rw, h * 0.42)

    // Bottom account & caption obstruction zone
    const bh = Math.round(h * 0.16)
    ctx.fillStyle = 'rgba(244, 63, 94, 0.22)'
    ctx.fillRect(4, h - bh - 4, w - 8, bh)
    ctx.strokeRect(4, h - bh - 4, w - 8, bh)
    ctx.setLineDash([])

    ctx.fillStyle = '#fecdd3'
    ctx.font = '600 9.5px -apple-system, sans-serif'
    ctx.fillText('平台底部文案遮挡安全区（关键字幕已避开）', 10, h - bh + 14)
    ctx.restore()
  }

  // ==================== DIRECT CANVAS MOUSE DRAGGING (STATE 5) ====================

  let dragMode = null // 'left' | 'right' | 'split' | 'mask'
  let dragStart = { x: 0, y: 0, maskLeft: 0, maskTop: 0, maskW: 0, maskH: 0 }

  function setupCanvasInteractions() {
    const canvas = document.getElementById('stageCanvas')
    canvas.addEventListener('mousedown', (e) => {
      if (state.drawer !== 'framing') return
      const rect = canvas.getBoundingClientRect()
      const px = ((e.clientX - rect.left) / rect.width) * 100
      const py = ((e.clientY - rect.top) / rect.height) * 100
      const b = state.frame.box
      const m = state.frame.mask

      if (
        m.enabled &&
        px >= m.left &&
        px <= m.right &&
        py >= m.top &&
        py <= m.bottom
      ) {
        dragMode = 'mask'
        dragStart = {
          x: px,
          y: py,
          maskLeft: m.left,
          maskTop: m.top,
          maskW: m.right - m.left,
          maskH: m.bottom - m.top,
        }
      } else if (Math.abs(px - state.frame.split) < 4) {
        dragMode = 'split'
      } else if (Math.abs(px - b.left) < 4.5) {
        dragMode = 'left'
      } else if (Math.abs(px - b.right) < 4.5) {
        dragMode = 'right'
      } else {
        // Click close to left/split adjusts nearest control intuitively
        dragMode = Math.abs(px - state.frame.split) < Math.abs(px - b.left) ? 'split' : 'left'
      }
    })

    window.addEventListener('mousemove', (e) => {
      if (!dragMode || state.drawer !== 'framing') return
      const canvasEl = document.getElementById('stageCanvas')
      const rect = canvasEl.getBoundingClientRect()
      const px = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100))
      const py = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100))
      const b = state.frame.box

      if (dragMode === 'left') {
        b.left = Math.max(0, Math.min(state.frame.split - 12, px))
      } else if (dragMode === 'right') {
        b.right = Math.min(100, Math.max(state.frame.split + 12, px))
      } else if (dragMode === 'split') {
        state.frame.split = Math.max(b.left + 12, Math.min(b.right - 12, px))
      } else if (dragMode === 'mask') {
        const nl = Math.max(0, Math.min(100 - dragStart.maskW, dragStart.maskLeft + (px - dragStart.x)))
        const nt = Math.max(0, Math.min(100 - dragStart.maskH, dragStart.maskTop + (py - dragStart.y)))
        state.frame.mask.left = nl
        state.frame.mask.right = nl + dragStart.maskW
        state.frame.mask.top = nt
        state.frame.mask.bottom = nt + dragStart.maskH
      }
      renderBottomDrawer()
      drawStageCanvas()
    })

    window.addEventListener('mouseup', () => {
      dragMode = null
    })
  }

  // ==================== PLAYBACK LOOP ====================

  let lastTick = 0
  function togglePlayback() {
    state.playing = !state.playing
    if (state.playing) {
      lastTick = performance.now()
      requestAnimationFrame(stepPlayback)
    }
    renderTimelineZone()
  }

  function updatePlayheadDOMOnly() {
    const clips = currentClips()
    const total = Math.max(0.1, totalDuration(clips))
    const currentGlobal = Math.min(total, globalPlayheadSeconds())
    const pct = Math.min(100, (currentGlobal / total) * 100)
    const timeEl = document.getElementById('scrubberTimeText')
    const fillEl = document.getElementById('globalTrackFill')
    const headEl = document.getElementById('globalPlayhead')
    const srcEl = document.getElementById('scrubberSourceText')
    const clip = clips[state.selectedClipIndex]
    if (timeEl) timeEl.textContent = `${formatTime(currentGlobal)} / ${formatTime(total)}`
    if (fillEl) fillEl.style.width = `${pct}%`
    if (headEl) headEl.style.left = `${pct}%`
    if (srcEl) {
      srcEl.textContent = clip?.assetId
        ? `原片 ${(clip.start + state.playheadInClip).toFixed(1)}s`
        : '待配画面槽'
    }
    const anchorBtn = document.getElementById('composerAnchorPill')
    if (anchorBtn && state.mode === 'editor' && state.anchorScope === 'clip') {
      const srcStr = clip?.assetId ? `原片 ${(clip.start + state.playheadInClip).toFixed(1)}s` : '空槽'
      anchorBtn.textContent = `📍 指向：第 #${state.selectedClipIndex + 1} 段 · ${formatTime(currentGlobal)} (${srcStr})`
    }
  }

  function stepPlayback(now) {
    if (!state.playing || state.mode !== 'editor') return
    const dt = Math.min(0.1, (now - lastTick) / 1000)
    lastTick = now
    const clips = currentClips()
    const cur = clips[state.selectedClipIndex]
    if (!cur) {
      state.playing = false
      renderTimelineZone()
      return
    }
    state.playheadInClip += dt
    let crossedClip = false
    if (state.playheadInClip >= cur.duration) {
      crossedClip = true
      if (state.selectedClipIndex + 1 < clips.length) {
        state.selectedClipIndex += 1
        state.playheadInClip = 0
      } else {
        state.selectedClipIndex = 0
        state.playheadInClip = 0
        state.playing = false
      }
    }
    if (crossedClip || !state.playing) {
      renderTimelineZone()
      renderRightAgent()
    } else {
      updatePlayheadDOMOnly()
    }
    drawStageCanvas()
    if (state.playing) requestAnimationFrame(stepPlayback)
  }

  // ==================== GLOBAL EVENTS & BOOT ====================

  function renderAll() {
    renderProtoBar()
    renderLeftSidebar()
    renderStartView()
    if (state.mode === 'editor') {
      renderEditorHeader()
      renderDiffBanner()
      renderStageToolbar()
      renderTimelineZone()
      renderBottomDrawer()
      renderPreflightPopover()
      requestAnimationFrame(drawStageCanvas)
    }
    renderRightAgent()
  }

  function initGlobalEvents() {
    document.getElementById('btnFoldNav').addEventListener('click', () => {
      state.navExpanded = !state.navExpanded
      renderLeftSidebar()
    })

    document.getElementById('btnAllFeatures').addEventListener('click', () => {
      state.navExpanded = !state.navExpanded
      renderLeftSidebar()
    })

    document.getElementById('btnToggleSidebar').addEventListener('click', () => {
      const sb = document.getElementById('leftSidebar')
      sb.classList.toggle('hidden')
      requestAnimationFrame(drawStageCanvas)
    })

    document.getElementById('composerAnchorPill').addEventListener('click', () => {
      state.anchorScope = state.anchorScope === 'clip' ? 'all' : 'clip'
      renderRightAgent()
    })

    const sendMessage = () => {
      const input = document.getElementById('agentInput')
      const txt = input.value.trim()
      if (!txt) return
      const anchor = document.getElementById('composerAnchorPill').textContent
      state.messages.push({ role: 'user', anchor, text: txt })
      input.value = ''

      // Smart contextual simulated reply
      let reply = '已记录你的修订偏好，并在当前剪辑版本中对齐了对应区间与字幕停留时长（≥1.5s）。'
      let trace = '✓ 已调用 video_propose_cut 更新非破坏性版本'
      if (/短|压|45|30/.test(txt)) {
        handleQuickAgentCommand('shorten')
        return
      } else if (/锁|留/.test(txt)) {
        handleQuickAgentCommand('padlock')
        return
      }
      state.messages.push({ role: 'agent', trace, text: reply })
      renderRightAgent()
    }

    document.getElementById('btnSendAgent').addEventListener('click', sendMessage)
    document.getElementById('agentInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        sendMessage()
      }
    })

    window.addEventListener('resize', () => {
      if (state.mode === 'editor') drawStageCanvas()
    })

    setupCanvasInteractions()
  }

  window.addEventListener('DOMContentLoaded', () => {
    initGlobalEvents()
    applyProtoState(2) // Default opens into State 2 clean review room; top strip reaches 1..7 in one click
  })
})()
