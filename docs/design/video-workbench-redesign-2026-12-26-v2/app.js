(() => {
  'use strict'

  const PROTO_VIEWS = [
    { id: 1, label: '1 视频态·B站横屏(默认)' },
    { id: 2, label: '2 大纲态·编辑主线' },
    { id: 3, label: '3 多Tab·抖音竖屏' },
    { id: 4, label: '4 展开控制·画布取景' },
    { id: 5, label: '5 一键+新建空工程' },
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

  const PLATFORMS = {
    bilibili: { id: 'bilibili', label: 'B站 16:9', short: 'B站', aspect: '16:9' },
    douyin: { id: 'douyin', label: '抖音 9:16', short: '抖音', aspect: '9:16' },
    'wechat-video': { id: 'wechat-video', label: '视频号 9:16', short: '视频号', aspect: '9:16' },
  }

  function buildRingProject() {
    const chaptersBili = [
      {
        id: 'ch1',
        title: '发出「继续」指令与 70 个元件入板确认',
        points: '展示空白环板载入后发出继续，70 个封装自动落板并人工点击保留改动',
        narration: '输入「继续」，70 个蓝牙戒指元件自动排入环形板框，核对无误后点击保留。',
        clipIds: ['c1', 'c2'],
        reading: '28.5s · 入板元件 70',
      },
      {
        id: 'ch2',
        title: '自动走线收敛：未连接飞线由 96 降至 57 条',
        points: '聚焦中心 nRF52840 主控扇出走线，对齐 180.6s 状态栏稳定读数 57 条',
        narration: '选定内圈优先扇出方案后，180.6s 状态栏稳定显示未连接飞线降至 57 条。',
        clipIds: ['c3'],
        reading: '180.6s · 未连接飞线 57',
      },
      {
        id: 'ch3',
        title: '翻查芯片手册净空规范 + 如实保留待修项收尾',
        points: '切屏核对 PDF 第 8 页天线净空截图，回板修正后如实交代剩余 39 条飞线',
        narration: '对照手册第 8 页修正 2.4G 天线禁布区，末尾如实保留剩余 39 条飞线留待下轮攻坚。',
        clipIds: ['c4', 'c5'],
        reading: '228.0s · 余 39 未连 / 6 短路',
      },
    ]

    const clipsBili60 = [
      {
        id: 'c1',
        chapterId: 'ch1',
        assetId: 'rec-a',
        start: 26.5,
        duration: 12.0,
        locked: true,
        voiceType: 'tts', // 'none' | 'source' | 'tts'
        voiceMuted: false,
        sceneKind: 'pcb-place',
        title: '指令继续 → 70元件入板',
        subtitle: '输入「继续」，70 个元件排入环形板框并人工确认保留',
      },
      {
        id: 'c2',
        chapterId: 'ch1',
        assetId: 'rec-a',
        start: 63.0,
        duration: 10.0,
        locked: false,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pcb-route-1',
        title: '内圈扇出走线预览',
        subtitle: '对比两套扇出策略，选定内圈优先走线',
      },
      {
        id: 'c3',
        chapterId: 'ch2',
        assetId: 'rec-a',
        start: 176.0,
        duration: 13.0,
        locked: false,
        voiceType: 'tts',
        voiceMuted: false,
        sceneKind: 'pcb-57',
        title: '飞线收敛至 57 条',
        subtitle: '✓ 180.6s 核实：未连接飞线由 96 降至 57 条',
        verifiedFact: true,
      },
      {
        id: 'c4',
        chapterId: 'ch3',
        assetId: 'rec-a',
        start: 211.0,
        duration: 13.0,
        locked: true,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pdf',
        warnCut: true,
        title: '查手册第8页发图核对',
        subtitle: '截图 nRF52840 手册天线净空区发给助手核对',
      },
      {
        id: 'c5',
        chapterId: 'ch3',
        assetId: 'rec-a',
        start: 226.0,
        duration: 12.0,
        locked: false,
        voiceType: 'tts',
        voiceMuted: false,
        sceneKind: 'pcb-end',
        title: '更新禁布区并如实留尾',
        subtitle: '✓ 仍余 39 条未连接与 6 处短路提示，留待下轮精修',
        verifiedFact: true,
      },
    ]

    const clipsDouyin50 = [
      {
        id: 'd1',
        chapterId: 'ch1',
        assetId: 'shot-b',
        start: 1.5,
        duration: 6.5,
        locked: true,
        voiceType: 'source',
        voiceMuted: false,
        sceneKind: 'macro-ring',
        title: '实拍：戒指柔性板微距开场',
        subtitle: '【真人原声】这就是刚在 Studio 里和 AI 一起排出来的蓝牙戒指电路板',
      },
      {
        id: 'd2',
        chapterId: 'ch1',
        assetId: 'rec-a',
        start: 27.0,
        duration: 11.5,
        locked: true,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pcb-place',
        title: '发出继续 → 70元件落板',
        subtitle: '发出继续指令，70 个元件自动落入圆环板框',
      },
      {
        id: 'd3',
        chapterId: 'ch2',
        assetId: 'rec-a',
        start: 176.5,
        duration: 12.5,
        locked: false,
        voiceType: 'tts',
        voiceMuted: false,
        sceneKind: 'pcb-57',
        title: '走线收敛飞线降至 57 条',
        subtitle: '✓ 180.6s 状态栏核实：飞线由 96 压到 57 条',
        verifiedFact: true,
      },
      {
        id: 'd4',
        chapterId: 'ch3',
        assetId: 'rec-a',
        start: 211.0,
        duration: 12.0,
        locked: true,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pdf',
        warnCut: true,
        title: '翻阅 PDF 手册截图核对',
        subtitle: '查手册天线净空参数，上下同帧核对对话与文档',
      },
      {
        id: 'd5',
        chapterId: 'ch3',
        assetId: 'shot-b',
        start: 10.5,
        duration: 8.0,
        locked: false,
        voiceType: 'source',
        voiceMuted: false,
        sceneKind: 'macro-ring',
        title: '实拍：指尖尺寸对比收尾',
        subtitle: '【真人原声】还剩 39 条飞线下期打通送去打样！',
      },
    ]

    const clipsRough160 = [
      {
        id: 'r1',
        chapterId: 'ch1',
        assetId: 'rec-a',
        start: 10.0,
        duration: 45.0,
        locked: true,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pcb-place',
        title: '初始化与70元件落板全过程',
        subtitle: '完整保留网表载入与 70 元件入板过程',
      },
      {
        id: 'r2',
        chapterId: 'ch2',
        assetId: 'rec-a',
        start: 60.0,
        duration: 62.0,
        locked: false,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pcb-57',
        title: '多轮走线与飞线降至57条',
        subtitle: '多轮 DRC 对比后飞线降至 57 条',
      },
      {
        id: 'r3',
        chapterId: 'ch3',
        assetId: 'rec-a',
        start: 192.5,
        duration: 52.5,
        locked: true,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pdf',
        title: '查芯片手册与39条未连留尾',
        subtitle: '对照手册修正禁布区并记录剩余 39 条未连',
      },
    ]

    const clipsInit246 = [
      {
        id: 'i1',
        chapterId: 'ch1',
        assetId: 'rec-a',
        start: 0,
        duration: 246.0,
        locked: false,
        voiceType: 'none',
        voiceMuted: true,
        sceneKind: 'pcb-57',
        title: '原片全长直通 (246.0s)',
        subtitle: '未裁剪原始录屏全长',
      },
    ]

    return {
      id: 'proj-ring',
      title: '蓝牙戒指演示',
      dir: '视频/蓝牙戒指演示',
      assets: [
        {
          id: 'rec-a',
          tag: 'A',
          cls: 'src-a',
          name: '2026-12-22_01-47-46.mp4',
          rel: '录屏/2026-12-22_01-47-46.mp4',
          meta: '1920×810 · 246s · 引用录屏',
        },
        {
          id: 'shot-b',
          tag: 'B',
          cls: 'src-b',
          name: '戒指实物微距竖拍.mp4',
          rel: '素材/戒指实物微距竖拍.mp4',
          meta: '1080×1920 · 18s · 实拍含原声',
        },
      ],
      versions: [
        {
          id: 'v3-bili',
          name: 'v3 · B站横屏',
          platform: 'bilibili',
          viewMode: 'video', // 'video' | 'outline'
          outlineSource: 'ai', // 'ai' | 'manual'
          goal: '向第一次见 Studio 的硬件工程师展示 AI 辅助画板与人工查手册核对的真实闭环',
          selectedClipIndex: 2,
          playheadInClip: 4.6,
          selectedChapterIndex: 1,
          clips: clipsBili60,
          chapters: JSON.parse(JSON.stringify(chaptersBili)),
        },
        {
          id: 'v3-douyin',
          name: 'v3 · 抖音竖屏',
          platform: 'douyin',
          viewMode: 'video',
          outlineSource: 'ai',
          goal: '短视频快节奏：前 6 秒先看戒指柔性板实物原声，再看 Studio 画板与手册核对',
          selectedClipIndex: 0,
          playheadInClip: 2.2,
          selectedChapterIndex: 0,
          clips: clipsDouyin50,
          chapters: JSON.parse(JSON.stringify(chaptersBili)),
        },
        {
          id: 'v2-rough',
          name: 'v2 · 粗剪版',
          platform: 'bilibili',
          viewMode: 'video',
          outlineSource: 'ai',
          goal: '完整保留多轮走线尝试的长版过程记录（159.5s）',
          selectedClipIndex: 1,
          playheadInClip: 8.0,
          selectedChapterIndex: 1,
          clips: clipsRough160,
          chapters: JSON.parse(JSON.stringify(chaptersBili)),
        },
        {
          id: 'v1-init',
          name: 'v1 · 初版',
          platform: 'bilibili',
          viewMode: 'video',
          outlineSource: 'ai',
          goal: '原始录屏初始归档',
          selectedClipIndex: 0,
          playheadInClip: 15.0,
          selectedChapterIndex: 0,
          clips: clipsInit246,
          chapters: JSON.parse(JSON.stringify(chaptersBili)),
        },
      ],
      openVersionIds: ['v3-bili', 'v3-douyin', 'v2-rough'],
      activeVersionId: 'v3-bili',
    }
  }

  function buildBlankProject(seq) {
    const folder = `新建视频-0${seq}`
    return {
      id: 'proj-new-' + seq,
      title: folder,
      dir: `视频/${folder}`,
      assets: [],
      versions: [
        {
          id: 'v1-blank',
          name: 'v1 · 初版',
          platform: 'bilibili',
          viewMode: 'video',
          outlineSource: 'manual',
          goal: '',
          selectedClipIndex: 0,
          playheadInClip: 0,
          selectedChapterIndex: 0,
          clips: [],
          chapters: [
            {
              id: 'bch-1',
              title: '第一幕：核心问题或开场展示（待补素材或写要点）',
              points: '可直接在此填写要点，或切回左栏点击「＋ 添加」导入录屏/视频素材',
              narration: '',
              clipIds: [],
              reading: '待关联素材',
            },
          ],
        },
      ],
      openVersionIds: ['v1-blank'],
      activeVersionId: 'v1-blank',
    }
  }

  const state = {
    protoView: 1,
    navExpanded: false,
    controlsExpanded: false, // Left sidebar Block 4 folded by default -> 1 clean line!
    newSeq: 2,
    projects: {
      'proj-ring': buildRingProject(),
    },
    activeProjectId: 'proj-ring',

    // Secondary editing controls (all housed in Left Sidebar Block 4!)
    framingMode: false,
    rawCompare: false,
    safeZone: false,
    diffOpen: false,
    preflightOpen: false,
    coverTime: 52.0,
    musicStyle: 'ambient-pluck',
    mutedCopy: true,
    playing: false,

    frame: {
      box: { left: 14, top: 4, right: 99, bottom: 95 },
      split: 67,
      mask: { enabled: true, left: 67.5, top: 6.5, right: 98, bottom: 20 },
    },

    messages: [
      {
        role: 'user',
        anchor: '🎬 v3 · B站横屏 [视频]',
        text: '保留 70 元件入板确认与 180.6s 飞线降至 57 条，再派生一个带实拍开场的抖音竖屏版 Tab。',
      },
      {
        role: 'agent',
        trace: '✓ 已生成 v3 · B站横屏 (60s) 与 v3 · 抖音竖屏 (50.5s) 两个版本 Tab',
        text: '已在中间为你同时打开两个版本 Tab：\n• 「v3 · B站横屏」采用 16:9 桌面纯净裁边 + 3 段 Kokoro 口播配音；\n• 「v3 · 抖音竖屏」首尾嵌入手机实拍原声，配乐在人声段已自动压低 -12dB。点击顶部 Tab 即可秒切对比。',
      },
    ],
  }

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
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2500)
  }

  function clearToast() {
    clearTimeout(toastTimer)
    const el = document.getElementById('studioToast')
    if (el) el.classList.add('hidden')
  }

  function curProject() {
    return state.projects[state.activeProjectId]
  }

  function curVersion() {
    const p = curProject()
    return p.versions.find((v) => v.id === p.activeVersionId) || p.versions[0]
  }

  function totalDuration(ver = curVersion()) {
    if (!ver || !ver.clips.length) return 0
    return Math.round(ver.clips.reduce((s, c) => s + c.duration, 0) * 10) / 10
  }

  function clipOffset(ver, idx) {
    let sum = 0
    for (let i = 0; i < idx && i < ver.clips.length; i++) sum += ver.clips[i].duration
    return Math.round(sum * 10) / 10
  }

  function globalPlayhead(ver = curVersion()) {
    if (!ver || !ver.clips.length) return 0
    return Math.round((clipOffset(ver, ver.selectedClipIndex) + ver.playheadInClip) * 10) / 10
  }

  function fmtTime(sec) {
    const s = Math.max(0, Number(sec) || 0)
    const m = Math.floor(s / 60)
    const r = (s - m * 60).toFixed(1)
    return `${String(m).padStart(2, '0')}:${r.padStart(4, '0')}`
  }

  // Directly create & initialize a blank project folder + initial version Tab (NO start wizard!)
  function createNewBlankProjectDirectly(silentToast = false) {
    const seq = state.newSeq++
    const blank = buildBlankProject(seq)
    state.projects[blank.id] = blank
    state.activeProjectId = blank.id
    state.protoView = 5
    state.controlsExpanded = false
    state.safeZone = false
    state.framingMode = false
    state.rawCompare = false
    state.diffOpen = false
    state.preflightOpen = false
    state.playing = false
    renderAll()
    if (!silentToast) {
      showToast(`✓ 已初始化工程目录 ${blank.dir}/ 并打开 v1 · 初版`)
    }
  }

  // Quick 5-view preset switcher in top 30px bar
  function applyProtoView(viewId) {
    state.protoView = viewId
    state.playing = false
    clearToast()

    // Ensure main ring project exists & reset clean state for views 1..4
    state.projects['proj-ring'] = buildRingProject()

    if (viewId === 1) {
      state.activeProjectId = 'proj-ring'
      state.controlsExpanded = false
      state.framingMode = false
      state.rawCompare = false
      state.safeZone = false
      state.diffOpen = false
      state.preflightOpen = false
      const p = curProject()
      p.activeVersionId = 'v3-bili'
      curVersion().viewMode = 'video'
    } else if (viewId === 2) {
      state.activeProjectId = 'proj-ring'
      state.controlsExpanded = false
      state.framingMode = false
      state.preflightOpen = false
      const p = curProject()
      p.activeVersionId = 'v3-bili'
      curVersion().viewMode = 'outline'
    } else if (viewId === 3) {
      state.activeProjectId = 'proj-ring'
      state.controlsExpanded = false
      state.framingMode = false
      state.safeZone = true
      state.preflightOpen = false
      const p = curProject()
      p.activeVersionId = 'v3-douyin'
      curVersion().viewMode = 'video'
    } else if (viewId === 4) {
      state.activeProjectId = 'proj-ring'
      state.controlsExpanded = true
      state.framingMode = true
      state.rawCompare = false
      state.preflightOpen = false
      const p = curProject()
      p.activeVersionId = 'v3-bili'
      curVersion().viewMode = 'video'
    } else if (viewId === 5) {
      state.controlsExpanded = false
      createNewBlankProjectDirectly(true)
      return
    }
    renderAll()
  }

  // ==================== RENDER: TOP PROTO BAR ====================

  function renderProtoBar() {
    const bar = document.getElementById('protoViewBar')
    bar.innerHTML = PROTO_VIEWS.map(
      (v) => `
      <button class="proto-view-btn ${state.protoView === v.id ? 'active' : ''}" data-pview="${v.id}">
        ${v.label}
      </button>
    `,
    ).join('')
    bar.querySelectorAll('[data-pview]').forEach((btn) => {
      btn.addEventListener('click', () => applyProtoView(Number(btn.dataset.pview)))
    })
  }

  // ==================== RENDER: LEFT SIDEBAR (STRICT 4 BLOCKS) ====================

  function renderLeftSidebar() {
    const chevron = document.getElementById('navFoldChevron')
    const title = document.getElementById('navFoldTitle')
    const actionText = document.getElementById('navFoldActionText')
    const grid = document.getElementById('navGrid')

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
      <button class="nav-cell ${item.active ? 'active' : ''}">
        <span style="font-size:13px;">${item.icon}</span>
        <span>${item.label}</span>
      </button>
    `,
    ).join('')

    const proj = curProject()
    const ver = curVersion()
    const activePlat = PLATFORMS[ver.platform] || PLATFORMS.bilibili
    const activeCtrlCount =
      (state.framingMode ? 1 : 0) +
      (state.rawCompare ? 1 : 0) +
      (state.safeZone ? 1 : 0) +
      (state.diffOpen ? 1 : 0)

    const scroll = document.getElementById('sidebarScroll')
    scroll.innerHTML = `
      <!-- 工程切换器 + 一键直接新建（无起步页） -->
      <div class="project-switcher-row">
        <select id="selProject" aria-label="切换视频工程">
          ${Object.values(state.projects)
            .map(
              (p) => `
            <option value="${p.id}" ${p.id === proj.id ? 'selected' : ''}>
              ${p.title} · ${p.dir}
            </option>
          `,
            )
            .join('')}
        </select>
        <button id="btnNewProj" title="直接在默认目录初始化新视频工程">+ 新建</button>
      </div>

      <!-- 区块 1：素材 -->
      <div class="rail-block">
        <div class="rail-head">
          <span>素材 (${proj.assets.length})</span>
          <button class="mini-action-btn" id="btnAddAsset">+ 添加</button>
        </div>
        ${
          proj.assets.length === 0
            ? `<div style="padding:8px;border:1px dashed var(--border-strong);border-radius:6px;font-size:11px;color:var(--text-muted);text-align:center;">
                 暂无素材，点右上「+ 添加」导入录屏或视频
               </div>`
            : proj.assets
                .map(
                  (a) => `
          <div class="asset-row">
            <span class="src-tag ${a.cls}">${a.tag}</span>
            <div class="asset-info">
              <div class="asset-name" title="${a.rel}">${a.name}</div>
              <div class="asset-meta">${a.meta}</div>
            </div>
            <button class="row-icon-btn" data-cite-asset="${a.rel}" title="引用到右侧 Agent">@</button>
            <button class="row-icon-btn del-btn" data-del-asset="${a.id}" title="从工程移除素材">×</button>
          </div>
        `,
                )
                .join('')
        }
      </div>

      <!-- 区块 2：版本迭代（点击打开为中间 Tab，支持真实删除） -->
      <div class="rail-block">
        <div class="rail-head">
          <span>版本迭代 (${proj.versions.length})</span>
          <button class="mini-action-btn" id="btnForkVersion">+ 派生版本</button>
        </div>
        ${proj.versions
          .map((v) => {
            const isAct = v.id === proj.activeVersionId
            const isOpen = proj.openVersionIds.includes(v.id)
            const pInfo = PLATFORMS[v.platform] || PLATFORMS.bilibili
            const dur = totalDuration(v)
            return `
            <div class="version-row ${isAct ? 'active' : ''} ${isOpen ? 'is-open' : ''}" data-open-ver="${v.id}">
              <div class="ver-main">
                <span class="ver-open-dot" title="${isOpen ? '已在右侧 Tab 打开' : '点击打开为 Tab'}"></span>
                <span class="ver-title">${v.name}</span>
              </div>
              <span class="ver-meta mono">${pInfo.aspect} · ${dur.toFixed(0)}s</span>
              <button class="row-icon-btn del-btn" data-del-ver="${v.id}" title="删除该中间版本">×</button>
            </div>
          `
          })
          .join('')}
      </div>

      <!-- 区块 3：发布平台与画幅（严格单行单选！） -->
      <div class="rail-block">
        <div class="rail-head">
          <span>发布平台与画幅</span>
          <button class="mini-action-btn" id="btnSpawnPlatTab" title="以另一平台画幅派生新 Tab">+ 平台Tab</button>
        </div>
        <div class="platform-single-row" role="radiogroup" aria-label="发布平台与画幅">
          ${Object.values(PLATFORMS)
            .map(
              (pl) => `
            <button class="plat-seg-btn ${ver.platform === pl.id ? 'active' : ''}" data-set-plat="${pl.id}">
              ${pl.label}
            </button>
          `,
            )
            .join('')}
        </div>
      </div>

      <!-- 区块 4：编辑控制（默认折叠仅一行，收纳全部画布与声音辅助按钮） -->
      <div class="rail-block">
        <button class="controls-fold-btn" id="btnToggleControls" aria-expanded="${state.controlsExpanded}">
          <span>${state.controlsExpanded ? '▾' : '▸'} 编辑控制</span>
          <span style="font-weight:400;font-size:10.5px;color:${activeCtrlCount ? '#93c5fd' : 'var(--text-muted)'};">
            ${activeCtrlCount ? `已启用 ${activeCtrlCount} 项` : '取景 / 安全区 / 配乐'}
          </span>
        </button>

        ${
          state.controlsExpanded
            ? `
        <div class="controls-drawer-body">
          <div class="ctrl-grid-2">
            <button class="ctrl-btn" aria-pressed="${state.framingMode}" id="ctrlFraming">⬚ 画布取景遮挡</button>
            <button class="ctrl-btn" aria-pressed="${state.rawCompare}" id="ctrlRawCompare">👁 原片同帧对照</button>
            <button class="ctrl-btn" aria-pressed="${state.safeZone}" id="ctrlSafeZone">📱 手机安全区</button>
            <button class="ctrl-btn" id="ctrlSetCover">🖼 设封面(${state.coverTime.toFixed(0)}s)</button>
            <button class="ctrl-btn" aria-pressed="${state.diffOpen}" id="ctrlDiff">⇄ 版本删减对照</button>
            <button class="ctrl-btn" aria-pressed="${state.preflightOpen}" id="ctrlPreflight">📦 导出交付预检</button>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:3px;border-top:1px solid var(--border);">
            <select id="ctrlMusic" style="flex:1;height:25px;padding:0 5px;font-size:11px;">
              <option value="ambient-pluck" ${state.musicStyle === 'ambient-pluck' ? 'selected' : ''}>🎵 轻拨弦 (人声自动压低)</option>
              <option value="tech-pulse" ${state.musicStyle === 'tech-pulse' ? 'selected' : ''}>🎵 极简电子律动</option>
              <option value="none" ${state.musicStyle === 'none' ? 'selected' : ''}>🔇 无背景配乐</option>
            </select>
            <label style="font-size:10.5px;color:var(--text-secondary);display:flex;align-items:center;gap:3px;cursor:pointer;">
              <input type="checkbox" id="ctrlMutedCopy" ${state.mutedCopy ? 'checked' : ''}/>无声版
            </label>
          </div>
        </div>
        `
            : ''
        }
      </div>
    `

    // Events for Left Sidebar
    document.getElementById('selProject').addEventListener('change', (e) => {
      state.activeProjectId = e.target.value
      state.framingMode = false
      state.playing = false
      renderAll()
    })

    document.getElementById('btnNewProj').addEventListener('click', () => {
      createNewBlankProjectDirectly(false)
    })

    document.getElementById('btnAddAsset').addEventListener('click', () => {
      const p = curProject()
      if (!p.assets.some((a) => a.id === 'rec-a')) {
        p.assets.push({
          id: 'rec-a',
          tag: 'A',
          cls: 'src-a',
          name: '2026-12-22_01-47-46.mp4',
          rel: '录屏/2026-12-22_01-47-46.mp4',
          meta: '1920×810 · 246s · 引用录屏',
        })
        const v = curVersion()
        if (v.clips.length === 0) {
          v.clips.push({
            id: 'nc-1',
            chapterId: v.chapters[0]?.id || 'bch-1',
            assetId: 'rec-a',
            start: 26.5,
            duration: 18.0,
            locked: false,
            voiceType: 'none',
            voiceMuted: true,
            sceneKind: 'pcb-place',
            title: '新导入录屏初剪片段',
            subtitle: '已载入 Studio 录屏，可直接播放或让右侧 Agent 粗剪',
          })
        }
        showToast('已导入「2026-12-22_01-47-46.mp4」并载入当前版本时间轴')
      } else if (!p.assets.some((a) => a.id === 'shot-b')) {
        p.assets.push({
          id: 'shot-b',
          tag: 'B',
          cls: 'src-b',
          name: '戒指实物微距竖拍.mp4',
          rel: '素材/戒指实物微距竖拍.mp4',
          meta: '1080×1920 · 18s · 实拍含原声',
        })
        showToast('已添加第二条素材「戒指实物微距竖拍.mp4」')
      } else {
        const extraId = 'asset-' + Date.now()
        p.assets.push({
          id: extraId,
          tag: 'C',
          cls: 'src-b',
          name: '功耗实测补录.mp4',
          rel: '录屏/功耗实测补录.mp4',
          meta: '1920×1080 · 32s · 引用录屏',
        })
        showToast('已添加补录素材「功耗实测补录.mp4」')
      }
      renderAll()
    })

    scroll.querySelectorAll('[data-cite-asset]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const inp = document.getElementById('agentInput')
        inp.value = `@${btn.dataset.citeAsset} ${inp.value}`.trim() + ' '
        inp.focus()
        showToast(`已将 ${btn.dataset.citeAsset} 引用至右侧 Agent`)
      })
    })

    scroll.querySelectorAll('[data-del-asset]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const id = btn.dataset.delAsset
        const p = curProject()
        p.assets = p.assets.filter((a) => a.id !== id)
        showToast('已从工程移除素材引用（原文件保留）')
        renderAll()
      })
    })

    // Version Iteration click -> open/focus Center Tab!
    scroll.querySelectorAll('[data-open-ver]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-del-ver]')) return
        const vid = row.dataset.openVer
        const p = curProject()
        if (!p.openVersionIds.includes(vid)) p.openVersionIds.push(vid)
        p.activeVersionId = vid
        state.playing = false
        renderAll()
      })
    })

    // Delete Version -> removes version & closes its Tab
    scroll.querySelectorAll('[data-del-ver]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const vid = btn.dataset.delVer
        const p = curProject()
        if (p.versions.length <= 1) {
          showToast('至少需保留 1 个工程版本')
          return
        }
        const removed = p.versions.find((v) => v.id === vid)
        p.versions = p.versions.filter((v) => v.id !== vid)
        p.openVersionIds = p.openVersionIds.filter((id) => id !== vid)
        if (!p.openVersionIds.length) p.openVersionIds.push(p.versions[0].id)
        if (p.activeVersionId === vid) p.activeVersionId = p.openVersionIds[0]
        showToast(`已删除版本「${removed?.name || vid}」并关闭对应 Tab`)
        renderAll()
      })
    })

    document.getElementById('btnForkVersion').addEventListener('click', () => {
      const p = curProject()
      const base = curVersion()
      const nextNum = p.versions.length + 1
      const forkedId = 'ver-' + Date.now()
      const forked = JSON.parse(JSON.stringify(base))
      forked.id = forkedId
      forked.name = `v${nextNum} · ${PLATFORMS[base.platform].short}派生`
      p.versions.unshift(forked)
      p.openVersionIds.push(forkedId)
      p.activeVersionId = forkedId
      showToast(`已派生新版本 Tab「${forked.name}」`)
      renderAll()
    })

    // Single-row platform switch
    scroll.querySelectorAll('[data-set-plat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const platId = btn.dataset.setPlat
        curVersion().platform = platId
        if (PLATFORMS[platId].aspect === '9:16' && state.framingMode) {
          state.framingMode = false
        }
        showToast(`当前 Tab 已切换为 ${PLATFORMS[platId].label}`)
        renderAll()
      })
    })

    document.getElementById('btnSpawnPlatTab').addEventListener('click', () => {
      const p = curProject()
      const base = curVersion()
      const nextPlat = base.platform === 'bilibili' ? 'wechat-video' : 'bilibili'
      const newId = 'ver-plat-' + Date.now()
      const copy = JSON.parse(JSON.stringify(base))
      copy.id = newId
      copy.platform = nextPlat
      copy.name = `v${p.versions.length} · ${PLATFORMS[nextPlat].short}${PLATFORMS[nextPlat].aspect === '9:16' ? '竖屏' : '横屏'}`
      p.versions.unshift(copy)
      p.openVersionIds.push(newId)
      p.activeVersionId = newId
      showToast(`已按 ${PLATFORMS[nextPlat].label} 新开版本 Tab「${copy.name}」`)
      renderAll()
    })

    // Collapsible Editing Controls
    document.getElementById('btnToggleControls').addEventListener('click', () => {
      state.controlsExpanded = !state.controlsExpanded
      renderLeftSidebar()
    })

    if (state.controlsExpanded) {
      document.getElementById('ctrlFraming').addEventListener('click', () => {
        curVersion().viewMode = 'video'
        state.framingMode = !state.framingMode
        if (state.framingMode) state.rawCompare = false
        renderAll()
      })
      document.getElementById('ctrlRawCompare').addEventListener('click', () => {
        curVersion().viewMode = 'video'
        state.rawCompare = !state.rawCompare
        if (state.rawCompare) state.framingMode = false
        renderAll()
      })
      document.getElementById('ctrlSafeZone').addEventListener('click', () => {
        curVersion().viewMode = 'video'
        state.safeZone = !state.safeZone
        renderAll()
      })
      document.getElementById('ctrlSetCover').addEventListener('click', () => {
        state.coverTime = globalPlayhead()
        showToast(`已将当前帧 (${state.coverTime.toFixed(1)}s) 设为本版本封面`)
        renderLeftSidebar()
      })
      document.getElementById('ctrlDiff').addEventListener('click', () => {
        curVersion().viewMode = 'video'
        state.diffOpen = !state.diffOpen
        renderAll()
      })
      document.getElementById('ctrlPreflight').addEventListener('click', () => {
        curVersion().viewMode = 'video'
        state.preflightOpen = !state.preflightOpen
        renderAll()
      })
      document.getElementById('ctrlMusic').addEventListener('change', (e) => {
        state.musicStyle = e.target.value
        renderAll()
      })
      document.getElementById('ctrlMutedCopy').addEventListener('change', (e) => {
        state.mutedCopy = e.target.checked
      })
    }
  }

  // ==================== RENDER: CENTER MULTI-VERSION TABS & SINGLE TOPBAR ====================

  function renderWorkbenchTabs() {
    const bar = document.getElementById('workbenchTabs')
    const proj = curProject()

    const versionTabsHtml = proj.openVersionIds
      .map((vid) => proj.versions.find((v) => v.id === vid))
      .filter(Boolean)
      .map((v) => {
        const isAct = v.id === proj.activeVersionId
        const icon = PLATFORMS[v.platform]?.aspect === '9:16' ? '📱' : '🎬'
        return `
          <div class="wb-tab ${isAct ? 'active' : ''}" data-tab-ver="${v.id}" role="tab" aria-selected="${isAct}">
            <span>${icon}</span>
            <span>${v.name}</span>
            <span class="tab-close" data-close-tab="${v.id}" title="关闭此 Tab（版本仍保留在左栏）">×</span>
          </div>
        `
      })
      .join('')

    bar.innerHTML = `
      <button class="wb-tab" title="项目首页">🏠</button>
      <button class="wb-tab">📄 蓝牙戒指复盘.md</button>
      ${versionTabsHtml}
    `

    bar.querySelectorAll('[data-tab-ver]').forEach((tabEl) => {
      tabEl.addEventListener('click', (e) => {
        if (e.target.closest('[data-close-tab]')) return
        proj.activeVersionId = tabEl.dataset.tabVer
        state.playing = false
        renderAll()
      })
    })

    bar.querySelectorAll('[data-close-tab]').forEach((closeEl) => {
      closeEl.addEventListener('click', (e) => {
        e.stopPropagation()
        const vid = closeEl.dataset.closeTab
        if (proj.openVersionIds.length <= 1) {
          showToast('当前保留最后一个打开的版本 Tab；可从左栏切换其他版本')
          return
        }
        proj.openVersionIds = proj.openVersionIds.filter((id) => id !== vid)
        if (proj.activeVersionId === vid) proj.activeVersionId = proj.openVersionIds[0]
        renderAll()
      })
    })
  }

  function renderTabTopbar() {
    const topbar = document.getElementById('tabTopbar')
    const ver = curVersion()
    const plat = PLATFORMS[ver.platform] || PLATFORMS.bilibili
    const dur = totalDuration(ver)

    let centerStatusHtml = ''
    if (ver.viewMode === 'video' && state.framingMode) {
      centerStatusHtml = `
        <div style="display:flex;align-items:center;gap:6px;padding:3px 9px;border-radius:6px;background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.4);color:#bae6fd;font-size:11px;">
          <span>⬚ 画布取景中：直接拖动蓝框、分界竖线(${state.frame.split.toFixed(0)}%)或打码框</span>
          <button class="mini-action-btn" id="btnExitFramingQuick" style="color:#fff;background:#0284c7;border-color:transparent;">完成 ✓</button>
        </div>
      `
    } else if (ver.viewMode === 'video' && state.rawCompare) {
      centerStatusHtml = `
        <div style="display:flex;align-items:center;gap:6px;padding:3px 9px;border-radius:6px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.4);color:#fde68a;font-size:11px;">
          <span>👁 原片同帧对照模式</span>
          <button class="mini-action-btn" id="btnExitRawQuick">退出</button>
        </div>
      `
    }

    topbar.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;">
        <div class="mode-segmented" role="tablist" aria-label="视图模式切换">
          <button class="mode-seg-btn ${ver.viewMode === 'video' ? 'active' : ''}" id="btnModeVideo">▶ 视频</button>
          <button class="mode-seg-btn ${ver.viewMode === 'outline' ? 'active' : ''}" id="btnModeOutline">☰ 大纲</button>
        </div>
        <span style="font-size:11.5px;color:var(--text-secondary);">
          <strong style="color:var(--text-primary);">${ver.name}</strong>
          &nbsp;·&nbsp; ${plat.label} &nbsp;·&nbsp; <span class="mono">${dur.toFixed(1)}s</span> (${ver.clips.length} 段)
        </span>
      </div>

      ${centerStatusHtml}

      <div style="display:flex;align-items:center;gap:7px;">
        <span style="font-size:11px;color:var(--text-muted);">✓ 已保存</span>
        <button class="btn-primary" id="btnExportMain" ${ver.clips.length === 0 ? 'disabled' : ''}>导出</button>
      </div>
    `

    document.getElementById('btnModeVideo').addEventListener('click', () => {
      ver.viewMode = 'video'
      if (state.protoView === 2) state.protoView = 1
      renderAll()
    })
    document.getElementById('btnModeOutline').addEventListener('click', () => {
      ver.viewMode = 'outline'
      state.protoView = 2
      state.playing = false
      renderAll()
    })
    const exitF = document.getElementById('btnExitFramingQuick')
    if (exitF) {
      exitF.addEventListener('click', () => {
        state.framingMode = false
        renderAll()
      })
    }
    const exitR = document.getElementById('btnExitRawQuick')
    if (exitR) {
      exitR.addEventListener('click', () => {
        state.rawCompare = false
        renderAll()
      })
    }
    document.getElementById('btnExportMain').addEventListener('click', () => {
      ver.viewMode = 'video'
      state.preflightOpen = !state.preflightOpen
      renderAll()
    })
  }

  // ==================== RENDER: VIDEO MODE (STAGE + REAL MULTI-TRACK TIMELINE) ====================

  function renderVideoMode() {
    const videoPane = document.getElementById('videoModePane')
    const outlinePane = document.getElementById('outlineModePane')
    const ver = curVersion()

    if (ver.viewMode !== 'video') {
      videoPane.classList.add('hidden')
      outlinePane.classList.remove('hidden')
      renderOutlineMode()
      return
    }
    videoPane.classList.remove('hidden')
    outlinePane.classList.add('hidden')

    // Optional Diff Strip (toggled from Left Sidebar Block 4)
    const diffEl = document.getElementById('diffStrip')
    if (state.diffOpen && ver.clips.length > 0) {
      diffEl.classList.remove('hidden')
      diffEl.innerHTML = `
        <div>
          <strong style="color:#93c5fd;">⇄ 版本删减对照：</strong>
          <span>相比「v2 · 粗剪版 159.5s」已省去重复 DRC 滚动与片尾误切 3D 窗口，保留全部 🔒 锁定操作段。</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="mini-action-btn" id="btnRestoreSampleClip" style="color:#93c5fd;border-color:rgba(59,130,246,0.4);">+ 补回 138.5s 焊盘复查(7.5s)</button>
          <button class="mini-action-btn" id="btnCloseDiffStrip">收起 ×</button>
        </div>
      `
      document.getElementById('btnRestoreSampleClip').addEventListener('click', () => {
        ver.clips.splice(Math.min(2, ver.clips.length), 0, {
          id: 'rest-' + Date.now(),
          chapterId: ver.chapters[1]?.id || 'ch2',
          assetId: 'rec-a',
          start: 138.5,
          duration: 7.5,
          locked: false,
          voiceType: 'none',
          voiceMuted: true,
          sceneKind: 'pcb-57',
          title: '焊盘间距放大复查(补回)',
          subtitle: '放大检查中心 QFN 焊盘与过孔安全间距',
        })
        state.diffOpen = false
        showToast(`已补回 7.5s 片段，当前版本时长更新为 ${totalDuration(ver).toFixed(1)}s`)
        renderAll()
      })
      document.getElementById('btnCloseDiffStrip').addEventListener('click', () => {
        state.diffOpen = false
        renderAll()
      })
    } else {
      diffEl.classList.add('hidden')
    }

    renderPreflightPopover()
    renderMultiTrackTimeline()
    requestAnimationFrame(() => {
      drawStageCanvas()
      drawAudioWaveforms()
    })
  }

  function renderMultiTrackTimeline() {
    const panel = document.getElementById('multitrackPanel')
    const ver = curVersion()
    const clips = ver.clips
    const total = Math.max(10, totalDuration(ver))
    const curSec = Math.min(total, globalPlayhead(ver))
    const playPct = clips.length ? (curSec / total) * 100 : 0
    const selClip = clips[ver.selectedClipIndex]

    // Build ruler ticks
    const step = total <= 70 ? 10 : total <= 180 ? 30 : 60
    const ticks = []
    for (let t = 0; t <= total; t += step) {
      ticks.push({ t, pct: (t / total) * 100 })
    }

    // Build Chapter Ribbon segments proportional to linked clips
    let chCursor = 0
    const chapterSegsHtml = clips.length
      ? ver.chapters
          .map((ch, idx) => {
            const chClips = clips.filter((c) => c.chapterId === ch.id)
            const chDur = chClips.reduce((s, c) => s + c.duration, 0)
            if (chDur <= 0) return ''
            const leftPct = (chCursor / total) * 100
            const widthPct = (chDur / total) * 100
            chCursor += chDur
            return `
            <div class="ch-ribbon-seg" data-ch-jump="${idx}" style="left:${leftPct}%;width:calc(${widthPct}% - 2px);" title="点击跳转，双击切至「大纲」编辑：${ch.title}">
              0${idx + 1} · ${ch.title}
            </div>
          `
          })
          .join('')
      : ''

    // Build Video V1 & Caption T1 blocks
    let clipCursor = 0
    const vBlocksHtml = []
    const tBlocksHtml = []
    clips.forEach((c, idx) => {
      const leftPct = (clipCursor / total) * 100
      const widthPct = (c.duration / total) * 100
      clipCursor += c.duration
      const cls =
        c.assetId === 'shot-b' ? 'clip-b' : c.assetId === 'rec-a' ? 'clip-a' : 'clip-empty'
      const srcBadge = c.assetId === 'shot-b' ? 'B实拍' : c.assetId === 'rec-a' ? 'A录屏' : '待补'
      vBlocksHtml.push(`
        <div class="v-clip-block ${cls} ${idx === ver.selectedClipIndex ? 'selected' : ''}" data-sel-clip="${idx}" style="left:${leftPct}%;width:calc(${widthPct}% - 2px);">
          <div class="v-clip-head">
            <span style="font-weight:600;color:${c.assetId === 'shot-b' ? '#6ee7b7' : '#93c5fd'};">${srcBadge} · ${c.duration.toFixed(1)}s</span>
            <span>${c.warnCut ? '⚠ ' : ''}${c.locked ? '🔒' : ''}</span>
          </div>
          <div class="v-clip-name">${c.title}</div>
        </div>
      `)
      if (c.subtitle) {
        tBlocksHtml.push(`
          <div class="t-cap-block" data-sel-clip="${idx}" style="left:${leftPct}%;width:calc(${widthPct}% - 3px);" title="${c.subtitle}">
            ${c.subtitle}
          </div>
        `)
      }
    })

    panel.innerHTML = `
      <!-- 播放控制条 -->
      <div class="mt-transport">
        <div style="display:flex;align-items:center;gap:8px;">
          <button class="${state.playing ? 'btn-active' : ''}" id="btnPlayToggle" style="width:62px;height:23px;padding:0 6px;font-weight:600;" ${!clips.length ? 'disabled' : ''}>
            ${state.playing ? '⏸ 暂停' : '▶ 播放'}
          </button>
          <span class="mono" id="mtTimeText" style="font-size:11px;color:var(--text-secondary);">
            ${fmtTime(curSec)} / ${fmtTime(clips.length ? total : 0)}
          </span>
        </div>

        ${
          selClip
            ? `
        <div style="display:flex;align-items:center;gap:6px;font-size:11px;">
          <span style="color:var(--text-muted);">当前片段 #${ver.selectedClipIndex + 1}：</span>
          <strong>${selClip.title}</strong>
          <button class="mini-action-btn" id="btnQuickLock">${selClip.locked ? '🔒 已锁定' : '🔓 锁定'}</button>
          <button class="mini-action-btn" id="btnQuickVoice" ${selClip.voiceType === 'none' ? 'disabled' : ''}>
            ${selClip.voiceType === 'none' ? '🔇 无声录屏' : selClip.voiceMuted ? '🔇 人声已关' : '🔊 人声开启'}
          </button>
        </div>
        `
            : `<span style="font-size:11px;color:var(--text-muted);">空时间轴 · 从左栏「+ 添加」导入素材，或切到顶栏「大纲」设计章节</span>`
        }
      </div>

      <!-- 多轨同步区：标尺 + 纲 + V1 视频 + T1 字幕 + A1 原声/口播波形 + A2 配乐波形 -->
      <div class="mt-tracks-wrap" id="mtTracksWrap">
        <div class="mt-row">
          <div class="mt-label" style="font-size:9.5px;color:var(--text-muted);">时间标尺</div>
          <div class="mt-lane ruler-lane" data-seek-lane="1">
            ${ticks.map((tk) => `<span class="ruler-tick mono" style="left:${tk.pct}%;">${fmtTime(tk.t)}</span>`).join('')}
          </div>
        </div>

        <div class="mt-row">
          <div class="mt-label"><span>纲 · 章节</span><span style="font-size:9.5px;color:#60a5fa;cursor:pointer;" id="btnJumpOutline">编辑</span></div>
          <div class="mt-lane chapter-lane" data-seek-lane="1">
            ${chapterSegsHtml}
          </div>
        </div>

        <div class="mt-row">
          <div class="mt-label"><span>V1 · 视频</span><span class="mono" style="font-size:9.5px;color:var(--text-muted);">${clips.length}段</span></div>
          <div class="mt-lane video-lane" data-seek-lane="1">
            ${vBlocksHtml.join('')}
          </div>
        </div>

        <div class="mt-row">
          <div class="mt-label"><span>T1 · 字幕</span><span style="font-size:9.5px;color:#fcd34d;">SRT</span></div>
          <div class="mt-lane caption-lane" data-seek-lane="1">
            ${tBlocksHtml.join('')}
          </div>
        </div>

        <div class="mt-row">
          <div class="mt-label"><span>A1 · 原声/旁白</span><span style="font-size:9.5px;color:#34d399;">🔊</span></div>
          <div class="mt-lane audio-lane" data-seek-lane="1">
            <canvas class="audio-wave-canvas" id="waveCanvasA1"></canvas>
          </div>
        </div>

        <div class="mt-row">
          <div class="mt-label"><span>A2 · 背景配乐</span><span style="font-size:9.5px;color:#818cf8;">🎵</span></div>
          <div class="mt-lane audio-lane" data-seek-lane="1">
            <canvas class="audio-wave-canvas" id="waveCanvasA2"></canvas>
          </div>
        </div>

        <!-- 贯穿全轨的播放指针 -->
        <div class="mt-playhead-line" id="mtPlayheadLine" style="left:calc(106px + (100% - 106px) * ${(playPct / 100).toFixed(4)});"></div>
      </div>
    `

    document.getElementById('btnPlayToggle').addEventListener('click', togglePlay)
    document.getElementById('btnJumpOutline').addEventListener('click', () => {
      ver.viewMode = 'outline'
      state.playing = false
      renderAll()
    })

    const btnLock = document.getElementById('btnQuickLock')
    if (btnLock && selClip) {
      btnLock.addEventListener('click', () => {
        selClip.locked = !selClip.locked
        showToast(selClip.locked ? '已锁定保护当前片段' : '已解锁当前片段')
        renderMultiTrackTimeline()
        requestAnimationFrame(drawAudioWaveforms)
      })
    }

    const btnVoice = document.getElementById('btnQuickVoice')
    if (btnVoice && selClip) {
      btnVoice.addEventListener('click', () => {
        selClip.voiceMuted = !selClip.voiceMuted
        showToast(
          selClip.voiceMuted
            ? '已静音本段人声，背景配乐恢复正常音量'
            : '已开启本段人声，背景配乐在此区间自动压低 -12dB',
        )
        renderMultiTrackTimeline()
        requestAnimationFrame(drawAudioWaveforms)
      })
    }

    panel.querySelectorAll('[data-sel-clip]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        const idx = Number(el.dataset.selClip)
        ver.selectedClipIndex = idx
        ver.playheadInClip = Math.min(1.8, ver.clips[idx].duration * 0.3)
        renderAll()
      })
    })

    panel.querySelectorAll('[data-ch-jump]').forEach((el) => {
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        ver.selectedChapterIndex = Number(el.dataset.chJump)
        ver.viewMode = 'outline'
        renderAll()
      })
    })

    // Click anywhere on any track lane to seek continuously across full video!
    panel.querySelectorAll('[data-seek-lane]').forEach((lane) => {
      lane.addEventListener('click', (e) => {
        if (!clips.length) return
        const rect = lane.getBoundingClientRect()
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
        const target = ratio * total
        let acc = 0
        for (let i = 0; i < clips.length; i++) {
          if (target <= acc + clips[i].duration || i === clips.length - 1) {
            ver.selectedClipIndex = i
            ver.playheadInClip = Math.max(0, Math.min(clips[i].duration - 0.1, target - acc))
            break
          }
          acc += clips[i].duration
        }
        renderAll()
      })
    })
  }

  // Draw crisp Retina Audio Waveforms for A1 (Voice/Source + TTS) and A2 (BGM with Auto-Ducking & Fade-out)
  function drawAudioWaveforms() {
    const c1 = document.getElementById('waveCanvasA1')
    const c2 = document.getElementById('waveCanvasA2')
    if (!c1 || !c2) return
    const ver = curVersion()
    const clips = ver.clips
    const total = Math.max(10, totalDuration(ver))
    const dpr = window.devicePixelRatio || 2

    ;[c1, c2].forEach((cv) => {
      const rect = cv.parentElement.getBoundingClientRect()
      cv.width = Math.max(200, Math.round(rect.width * dpr))
      cv.height = Math.round(30 * dpr)
    })

    const w = c1.width / dpr
    const h = 30
    const ctx1 = c1.getContext('2d')
    const ctx2 = c2.getContext('2d')
    ctx1.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx2.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx1.clearRect(0, 0, w, h)
    ctx2.clearRect(0, 0, w, h)

    if (!clips.length) return

    // Build voice activity intervals for A1 and ducking lookup for A2
    const intervals = []
    let acc = 0
    clips.forEach((c) => {
      const activeVoice = c.voiceType !== 'none' && !c.voiceMuted
      intervals.push({
        start: acc,
        end: acc + c.duration,
        voiceType: c.voiceType,
        activeVoice,
        title: c.title,
      })
      acc += c.duration
    })

    function findInterval(t) {
      return intervals.find((iv) => t >= iv.start && t < iv.end) || intervals[intervals.length - 1]
    }

    // Draw A1: Speech / Source Audio Waveform
    intervals.forEach((iv) => {
      const x1 = (iv.start / total) * w
      const x2 = (iv.end / total) * w
      if (iv.activeVoice) {
        ctx1.fillStyle =
          iv.voiceType === 'source' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(56, 189, 248, 0.12)'
        ctx1.fillRect(x1 + 1, 2, Math.max(2, x2 - x1 - 2), h - 4)
      } else {
        ctx1.strokeStyle = 'rgba(148, 163, 184, 0.22)'
        ctx1.setLineDash([3, 3])
        ctx1.beginPath()
        ctx1.moveTo(x1 + 2, h / 2)
        ctx1.lineTo(x2 - 2, h / 2)
        ctx1.stroke()
        ctx1.setLineDash([])
      }
    })

    const barStep = 3
    for (let px = 2; px < w - 2; px += barStep) {
      const t = (px / w) * total
      const iv = findInterval(t)
      if (iv && iv.activeVoice) {
        const syll = Math.abs(Math.sin(t * 9.5) * Math.cos(t * 3.7))
        const amp = Math.max(2, syll * 10)
        ctx1.fillStyle = iv.voiceType === 'source' ? '#10b981' : '#38bdf8'
        ctx1.fillRect(px, h / 2 - amp, 1.8, amp * 2)
      }
    }

    // Crisp pill labels on top of A1 voice segments
    intervals.forEach((iv) => {
      const x1 = (iv.start / total) * w
      const x2 = (iv.end / total) * w
      if (iv.activeVoice && x2 - x1 > 56) {
        const lbl = iv.voiceType === 'source' ? '实拍原声' : 'Kokoro旁白'
        const lw = iv.voiceType === 'source' ? 46 : 58
        ctx1.fillStyle = 'rgba(15, 17, 23, 0.86)'
        ctx1.fillRect(x1 + 4, 2, lw, 12)
        ctx1.fillStyle = iv.voiceType === 'source' ? '#6ee7b7' : '#7dd3fc'
        ctx1.font = '600 8.5px -apple-system, sans-serif'
        ctx1.fillText(lbl, x1 + 7, 11)
      }
    })

    // Draw A2: Background Music Waveform with Auto-Ducking (-12dB under voice) & Tail Fade-Out
    if (state.musicStyle === 'none') {
      ctx2.fillStyle = '#64748b'
      ctx2.font = '10px -apple-system, sans-serif'
      ctx2.fillText('配乐已关闭', 8, 19)
      return
    }

    // Draw ducking envelope guide curve
    ctx2.strokeStyle = 'rgba(129, 140, 248, 0.45)'
    ctx2.lineWidth = 1
    ctx2.beginPath()
    for (let px = 0; px <= w; px += 4) {
      const t = (px / w) * total
      const iv = findInterval(t)
      const duckGain = iv && iv.activeVoice ? 0.34 : 0.92
      const fadeGain = total - t < 2.5 ? Math.max(0.05, (total - t) / 2.5) : 1
      const envY = h / 2 - duckGain * fadeGain * 11
      if (px === 0) ctx2.moveTo(px, envY)
      else ctx2.lineTo(px, envY)
    }
    ctx2.stroke()

    for (let px = 2; px < w - 2; px += barStep) {
      const t = (px / w) * total
      const iv = findInterval(t)
      const duckGain = iv && iv.activeVoice ? 0.34 : 0.92
      const fadeGain = total - t < 2.5 ? Math.max(0.04, (total - t) / 2.5) : 1
      const beat = 0.55 + 0.45 * Math.abs(Math.sin(t * 6.2 + 0.8))
      const amp = Math.max(1.2, beat * duckGain * fadeGain * 11)
      ctx2.fillStyle = iv && iv.activeVoice ? 'rgba(129, 140, 248, 0.55)' : '#818cf8'
      ctx2.fillRect(px, h / 2 - amp, 1.8, amp * 2)
    }

    const bgmLabel =
      state.musicStyle === 'ambient-pluck'
        ? '轻拨弦 · 人声区间自动压低 -12dB · 结尾淡出'
        : '极简电子律动 · 自动避让人声 · 结尾淡出'
    ctx2.fillStyle = 'rgba(15, 17, 23, 0.86)'
    ctx2.fillRect(4, 2, 198, 12)
    ctx2.fillStyle = '#c7d2fe'
    ctx2.font = '600 8.5px -apple-system, sans-serif'
    ctx2.fillText(bgmLabel, 7, 11)
  }

  // ==================== RENDER: STATE B · OUTLINE-FIRST WORKSPACE ====================

  function renderOutlineMode() {
    const pane = document.getElementById('outlineModePane')
    const ver = curVersion()
    const isManual = ver.outlineSource === 'manual'

    pane.innerHTML = `
      <div class="outline-container">
        <div class="outline-summary-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <strong style="font-size:14px;">大纲与叙事主线设计 · ${ver.name}</strong>
              <span style="padding:2px 8px;border-radius:999px;font-size:10.5px;background:${isManual ? 'rgba(16,185,129,0.15)' : 'rgba(59,130,246,0.15)'};color:${isManual ? '#6ee7b7' : '#93c5fd'};border:1px solid ${isManual ? 'rgba(16,185,129,0.4)' : 'rgba(59,130,246,0.38)'};">
                ${isManual ? '✓ 手动编辑确认' : '✦ AI 看片自动整理'}
              </span>
            </div>
            <div style="display:flex;gap:6px;">
              <button id="btnAddOutlineChapter">+ 新增章节</button>
              <button class="btn-primary" id="btnAgentPolishOutline">✦ 让 Agent 调整大纲</button>
            </div>
          </div>

          <label style="display:flex;flex-direction:column;gap:4px;">
            <span style="font-size:11px;color:var(--text-secondary);">本版本核心目的与受众约束</span>
            <input type="text" id="inpOutlineGoal" value="${ver.goal}" placeholder="例如：给第一次见 Studio 的人看 AI 辅助画板与人工核对闭环，不夸大未完成项…" />
          </label>
        </div>

        <div class="outline-chapters-list">
          ${ver.chapters
            .map((ch, idx) => {
              const linked = ver.clips.filter((c) => c.chapterId === ch.id)
              const linkedDur = linked.reduce((s, c) => s + c.duration, 0)
              return `
              <div class="outline-chapter-card ${ver.selectedChapterIndex === idx ? 'active-ch' : ''}" data-ch-card="${idx}">
                <div class="och-left">
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="mono" style="font-weight:700;color:#60a5fa;">第 ${idx + 1} 幕</span>
                    <input type="text" data-och-title="${idx}" value="${ch.title}" style="flex:1;font-weight:600;" aria-label="章节标题" />
                    <button class="mini-action-btn" data-och-move="${idx}:-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button class="mini-action-btn" data-och-move="${idx}:1" ${idx === ver.chapters.length - 1 ? 'disabled' : ''}>↓</button>
                    <button class="mini-action-btn" data-och-del="${idx}" ${ver.chapters.length <= 1 ? 'disabled' : ''}>×</button>
                  </div>
                  <label style="display:flex;flex-direction:column;gap:3px;">
                    <span style="font-size:10.5px;color:var(--text-muted);">画面要点 / 口播与字幕文案</span>
                    <textarea rows="2" data-och-narr="${idx}">${ch.narration || ch.points}</textarea>
                  </label>
                </div>

                <div class="och-right">
                  <div>
                    <div style="font-size:10.5px;color:var(--text-secondary);margin-bottom:4px;">关联视频与证据读数</div>
                    ${
                      linked.length > 0
                        ? `<div style="font-size:11.5px;font-weight:600;color:#dbeafe;">已关联 ${linked.length} 段画面 · 共 ${linkedDur.toFixed(1)}s</div>
                           <div style="font-size:10.5px;color:#6ee7b7;margin-top:3px;">🔍 ${ch.reading || '已对齐原片时间戳'}</div>`
                        : `<div style="font-size:11px;color:#fcd34d;">🧩 待补画面槽（尚未绑定视频片段）</div>`
                    }
                  </div>
                  <div style="display:flex;gap:6px;justify-content:flex-end;">
                    ${
                      linked.length > 0
                        ? `<button class="mini-action-btn" data-preview-ch="${idx}" style="color:#93c5fd;">▶ 切到视频预览此幕</button>`
                        : `<button class="mini-action-btn" data-bind-ch="${idx}" style="color:#6ee7b7;border-color:rgba(16,185,129,0.4);">+ 绑定实拍/录屏片段</button>`
                    }
                  </div>
                </div>
              </div>
            `
            })
            .join('')}
        </div>
      </div>
    `

    document.getElementById('inpOutlineGoal').addEventListener('input', (e) => {
      ver.goal = e.target.value
      ver.outlineSource = 'manual'
    })

    pane.querySelectorAll('[data-ch-card]').forEach((card) => {
      card.addEventListener('click', () => {
        ver.selectedChapterIndex = Number(card.dataset.chCard)
        renderRightAgent()
      })
    })

    pane.querySelectorAll('[data-och-title]').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const i = Number(inp.dataset.ochTitle)
        ver.chapters[i].title = e.target.value
        ver.outlineSource = 'manual'
      })
    })

    pane.querySelectorAll('[data-och-narr]').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        const i = Number(ta.dataset.ochNarr)
        ver.chapters[i].narration = e.target.value
        ver.outlineSource = 'manual'
      })
    })

    pane.querySelectorAll('[data-och-move]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const [iStr, dStr] = btn.dataset.ochMove.split(':')
        const i = Number(iStr)
        const to = i + Number(dStr)
        const arr = ver.chapters
        ;[arr[i], arr[to]] = [arr[to], arr[i]]
        ver.outlineSource = 'manual'
        ver.selectedChapterIndex = to
        showToast('已调整大纲章节顺序')
        renderAll()
      })
    })

    pane.querySelectorAll('[data-och-del]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const i = Number(btn.dataset.ochDel)
        ver.chapters.splice(i, 1)
        ver.selectedChapterIndex = Math.max(0, i - 1)
        ver.outlineSource = 'manual'
        renderAll()
      })
    })

    pane.querySelectorAll('[data-preview-ch]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const ch = ver.chapters[Number(btn.dataset.previewCh)]
        const clipIdx = ver.clips.findIndex((c) => c.chapterId === ch.id)
        if (clipIdx >= 0) {
          ver.selectedClipIndex = clipIdx
          ver.playheadInClip = 0.8
        }
        ver.viewMode = 'video'
        renderAll()
      })
    })

    pane.querySelectorAll('[data-bind-ch]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const idx = Number(btn.dataset.bindCh)
        const ch = ver.chapters[idx]
        const proj = curProject()
        if (!proj.assets.length) {
          proj.assets.push({
            id: 'rec-a',
            tag: 'A',
            cls: 'src-a',
            name: '2026-12-22_01-47-46.mp4',
            rel: '录屏/2026-12-22_01-47-46.mp4',
            meta: '1920×810 · 246s · 引用录屏',
          })
        }
        const assetId = proj.assets.some((a) => a.id === 'shot-b') ? 'shot-b' : proj.assets[0].id
        const newClip = {
          id: 'clip-' + Date.now(),
          chapterId: ch.id,
          assetId,
          start: 2.0,
          duration: 7.0,
          locked: false,
          voiceType: assetId === 'shot-b' ? 'source' : 'tts',
          voiceMuted: false,
          sceneKind: assetId === 'shot-b' ? 'macro-ring' : 'pcb-57',
          title: ch.title.slice(0, 14),
          subtitle: ch.narration || ch.title,
        }
        ver.clips.push(newClip)
        ch.clipIds.push(newClip.id)
        showToast(`已为第 ${idx + 1} 幕绑定视频与音轨片段`)
        renderAll()
      })
    })

    document.getElementById('btnAddOutlineChapter').addEventListener('click', () => {
      ver.chapters.push({
        id: 'ch-' + Date.now(),
        title: '新增幕：蓝牙戒指实物佩戴与下期打样预告',
        points: '补充实物上手特写，呼应前文保留的 39 条待修飞线',
        narration: '排完主体走线后看一下实物尺寸，剩下 39 条飞线我们下期打通去打样。',
        clipIds: [],
        reading: '待补画面槽',
      })
      ver.outlineSource = 'manual'
      ver.selectedChapterIndex = ver.chapters.length - 1
      showToast('已新增章节，可直接绑定素材或让 Agent 自动配段')
      renderAll()
    })

    document.getElementById('btnAgentPolishOutline').addEventListener('click', () => {
      state.messages.push({
        role: 'user',
        anchor: `📋 ${ver.name} [大纲]`,
        text: '按更抓人的叙事节奏润色当前大纲：开头直接亮出 70 个元件入板，每幕口播控制在 25 字以内。',
      })
      if (ver.chapters[0]) {
        ver.chapters[0].title = '开场钩子：一句话让 AI 将 70 个元件排入戒指环板'
        ver.chapters[0].narration = '输入继续，70 个元件瞬间落入环板，人工核对后点保留。'
      }
      ver.outlineSource = 'manual'
      state.messages.push({
        role: 'agent',
        trace: `✓ 已更新「${ver.name}」大纲章节与精简口播词`,
        text: '已收紧本版本大纲节奏：第一幕改为强动作开场钩子，并将每幕口播压缩至 25 字以内，严格保留 70 元件 / 57 飞线 / 39 未连三处真实读数。',
      })
      showToast('Agent 已更新本 Tab 大纲与口播词')
      renderAll()
    })
  }

  function renderPreflightPopover() {
    const pop = document.getElementById('preflightPopover')
    const ver = curVersion()
    if (!state.preflightOpen || ver.viewMode !== 'video') {
      pop.classList.add('hidden')
      return
    }
    pop.classList.remove('hidden')
    const plat = PLATFORMS[ver.platform] || PLATFORMS.bilibili

    pop.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <strong style="font-size:13px;">📦 导出预检 · ${ver.name}</strong>
        <button class="mini-action-btn" id="btnClosePf">关闭 ×</button>
      </div>
      <div class="pf-box">
        <div style="display:flex;justify-content:space-between;">
          <span>• 数字事实字幕核对（70 元件 / 57 飞线 / 39 未连）</span>
          <span style="color:#6ee7b7;">已对齐证据帧 ✓</span>
        </div>
        <div style="display:flex;justify-content:space-between;">
          <span>• 隐私保护（裁除左侧项目树 + 右上路径打码）</span>
          <span style="color:#6ee7b7;">已启用 ✓</span>
        </div>
        <div style="display:flex;justify-content:space-between;">
          <span>• 音轨混音（A1 人声区间 A2 配乐自动压低 -12dB）</span>
          <span style="color:#6ee7b7;">就绪 ✓</span>
        </div>
      </div>
      <div class="pf-box" style="color:var(--text-secondary);">
        <div>输出目录：<code class="mono">${curProject().dir}/成片/${ver.name.replace(/\s+/g, '')}/</code></div>
        <div>包含：<code class="mono">${plat.aspect.replace(':', 'x')}.mp4</code>${state.mutedCopy ? ' + <code class="mono">无声版.mp4</code>' : ''} + <code class="mono">封面.jpg</code> + <code class="mono">字幕.srt</code></div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button id="btnCancelPf">返回</button>
        <button class="btn-primary" id="btnConfirmPf">确认导出</button>
      </div>
    `

    document.getElementById('btnClosePf').addEventListener('click', () => {
      state.preflightOpen = false
      renderPreflightPopover()
    })
    document.getElementById('btnCancelPf').addEventListener('click', () => {
      state.preflightOpen = false
      renderPreflightPopover()
    })
    document.getElementById('btnConfirmPf').addEventListener('click', () => {
      state.preflightOpen = false
      renderAll()
      showToast(`✓ 已导出「${ver.name}」至 ${curProject().dir}/成片/ 目录`)
    })
  }

  // ==================== RENDER: RIGHT UNIFIED AGENT ====================

  function renderRightAgent() {
    const box = document.getElementById('agentMessages')
    box.innerHTML = state.messages
      .map((m) =>
        m.role === 'user'
          ? `<div class="msg-user">
               <span class="msg-anchor-tag">${m.anchor}</span>
               <div>${m.text}</div>
             </div>`
          : `<div class="msg-agent">
               <div class="tool-trace">${m.trace}</div>
               <div style="white-space:pre-line;">${m.text}</div>
             </div>`,
      )
      .join('')
    box.scrollTop = box.scrollHeight

    const ver = curVersion()
    const chipsEl = document.getElementById('agentQuickChips')
    const chips =
      ver.viewMode === 'outline'
        ? [
            { label: '✦ 精简每幕口播到20字内', cmd: 'tighten-outline' },
            { label: '➕ 补一幕实物佩戴收尾', cmd: 'add-outro-ch' },
          ]
        : [
            { label: '✦ 派生 40s 极速版 Tab', cmd: 'fork-40s' },
            { label: '🔒 锁住当前段并多留 1.5s', cmd: 'lock-pad' },
            { label: '📝 生成当前平台发布配文', cmd: 'gen-copy' },
          ]
    chipsEl.innerHTML = chips
      .map((c) => `<button class="quick-chip" data-acmd="${c.cmd}">${c.label}</button>`)
      .join('')
    chipsEl.querySelectorAll('[data-acmd]').forEach((b) => {
      b.addEventListener('click', () => runQuickAgentCmd(b.dataset.acmd))
    })

    const anchorPill = document.getElementById('composerAnchorPill')
    if (ver.viewMode === 'outline') {
      const ch = ver.chapters[ver.selectedChapterIndex] || ver.chapters[0]
      anchorPill.textContent = `📋 ${ver.name} [大纲] · 第${ver.selectedChapterIndex + 1}幕 ${ch ? ch.title.slice(0, 8) : ''}`
    } else if (!ver.clips.length) {
      anchorPill.textContent = `🎬 ${ver.name} [空时间轴]`
    } else {
      anchorPill.textContent = `📍 ${ver.name} [视频] · #${ver.selectedClipIndex + 1} (${fmtTime(globalPlayhead(ver))})`
    }
  }

  function runQuickAgentCmd(cmd) {
    const proj = curProject()
    const ver = curVersion()
    const anchor = document.getElementById('composerAnchorPill').textContent

    if (cmd === 'tighten-outline') {
      document.getElementById('btnAgentPolishOutline')?.click()
      return
    }
    if (cmd === 'add-outro-ch') {
      document.getElementById('btnAddOutlineChapter')?.click()
      return
    }
    if (cmd === 'fork-40s') {
      const id = 'v4-fast-' + Date.now()
      const fastClips = ver.clips.filter((c, i) => c.locked || i === 2)
      const forked = JSON.parse(JSON.stringify(ver))
      forked.id = id
      forked.name = 'v4 · 极速版'
      forked.clips = fastClips.length ? fastClips : ver.clips.slice(0, 2)
      forked.selectedClipIndex = 0
      forked.playheadInClip = 0.5
      proj.versions.unshift(forked)
      proj.openVersionIds.push(id)
      proj.activeVersionId = id
      state.messages.push({
        role: 'user',
        anchor,
        text: '基于当前版本派生一个 40 秒左右的极速版 Tab，保留锁定段。',
      })
      state.messages.push({
        role: 'agent',
        trace: '✓ 已新建版本「v4 · 极速版」并在中间打开独立 Tab',
        text: `已派生「v4 · 极速版」（共 ${totalDuration(forked).toFixed(1)}s），保留了全部锁定动作与飞线 57 条证据段，原 Tab 未受影响。`,
      })
      showToast('已生成并切换到新 Tab「v4 · 极速版」')
    } else if (cmd === 'lock-pad') {
      const clip = ver.clips[ver.selectedClipIndex]
      if (clip) {
        clip.locked = true
        clip.duration = Math.round((clip.duration + 1.5) * 10) / 10
        state.messages.push({ role: 'user', anchor, text: '把当前段锁住，结尾多留 1.5 秒。' })
        state.messages.push({
          role: 'agent',
          trace: `✓ 已锁定片段 #${ver.selectedClipIndex + 1} 并延长至 ${clip.duration}s`,
          text: '已更新当前版本时间轴及音轨配乐对齐。',
        })
      }
    } else if (cmd === 'gen-copy') {
      const plat = PLATFORMS[ver.platform] || PLATFORMS.bilibili
      state.messages.push({ role: 'user', anchor, text: `生成适合 ${plat.short} 的发布标题与简介。` })
      state.messages.push({
        role: 'agent',
        trace: `✓ 已按 ${plat.label} 规范生成配文`,
        text: `【${plat.short}配文草稿】4 分钟画板浓缩实录：看 AI 将 70 个元件排入蓝牙戒指环板，飞线从 96 压到 57，查芯片手册核对净空，余 39 条下期攻坚！`,
      })
    }
    renderAll()
  }

  // ==================== STAGE CANVAS RENDERING ====================

  function drawStudioRawFrame(ctx, w, h, sourceTime, sceneKind, applyMask) {
    ctx.save()
    ctx.fillStyle = '#14161a'
    ctx.fillRect(0, 0, w, h)

    const topH = Math.round(h * 0.055)
    ctx.fillStyle = '#0e1013'
    ctx.fillRect(0, 0, w, topH)
    ctx.fillStyle = '#64748b'
    ctx.font = '600 10px -apple-system, sans-serif'
    ctx.fillText('CCLink Studio · 蓝牙戒指 PCB 复刻', 14, topH - 7)

    const leftW = Math.round(w * 0.14)
    ctx.fillStyle = '#1b1d22'
    ctx.fillRect(0, topH, leftW, h - topH)
    ctx.fillStyle = '#ef4444'
    ctx.font = '600 9.5px -apple-system, sans-serif'
    ctx.fillText('🔒 私有项目目录', 8, topH + 18)
    ctx.fillStyle = '#8b93a1'
    ctx.font = '9px -apple-system, sans-serif'
    ;['▸ 医疗客户NDA方案/', '▸ 产线报价单.xlsx', '▾ 蓝牙戒指项目/', '  ring-flex.kicad_pcb'].forEach(
      (f, idx) => ctx.fillText(f, 8, topH + 36 + idx * 17),
    )

    const splitX = Math.round(w * 0.67)
    const centerW = splitX - leftW
    const statusH = 24
    const centerH = h - topH - statusH

    if (sceneKind === 'pdf') {
      ctx.fillStyle = '#232730'
      ctx.fillRect(leftW, topH, centerW, centerH)
      const pw = Math.round(centerW * 0.84)
      const ph = Math.round(centerH * 0.86)
      const px = leftW + Math.round((centerW - pw) / 2)
      const py = topH + Math.round((centerH - ph) / 2)
      ctx.fillStyle = '#f8fafc'
      ctx.fillRect(px, py, pw, ph)
      ctx.fillStyle = '#0f172a'
      ctx.font = '700 12px -apple-system, sans-serif'
      ctx.fillText('nRF52840 Datasheet · Page 8: 2.4GHz Antenna Keep-out', px + 16, py + 24)
      ctx.fillStyle = 'rgba(250, 204, 21, 0.35)'
      ctx.fillRect(px + 14, py + 42, pw - 28, 42)
      ctx.strokeStyle = '#eab308'
      ctx.strokeRect(px + 14, py + 42, pw - 28, 42)
      ctx.fillStyle = '#1e293b'
      ctx.font = '600 10.5px -apple-system, sans-serif'
      ctx.fillText('Keep-out Zone: Inner ring arc R=8.4..9.6mm remove ground pour', px + 22, py + 67)
      ctx.strokeStyle = '#2563eb'
      ctx.lineWidth = 1.6
      ctx.strokeRect(px + 22, py + 102, 145, 72)
      ctx.fillStyle = '#2563eb'
      ctx.fillText('ANT1 Clearance >= 1.2mm', px + 30, py + 142)
    } else {
      ctx.fillStyle = '#090d14'
      ctx.fillRect(leftW, topH, centerW, centerH)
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

      ctx.strokeStyle = '#eab308'
      ctx.lineWidth = 2.2
      ctx.beginPath()
      ctx.arc(cx, cy, outerR, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(cx, cy, innerR, 0, Math.PI * 2)
      ctx.stroke()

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

      const compCount = 36
      for (let i = 0; i < compCount; i++) {
        const ang = (i / compCount) * Math.PI * 2
        const r = innerR + (outerR - innerR) * (i % 2 === 0 ? 0.34 : 0.68)
        const px = cx + Math.cos(ang) * r
        const py = cy + Math.sin(ang) * r

        ctx.strokeStyle = i % 3 === 0 ? '#10b981' : '#f97316'
        ctx.lineWidth = 1.3
        ctx.beginPath()
        ctx.moveTo(px, py)
        ctx.lineTo(cx + Math.cos(ang + 0.22) * r, cy + Math.sin(ang + 0.22) * r)
        ctx.stroke()

        const airMod = sceneKind === 'pcb-place' ? 2 : sceneKind === 'pcb-57' ? 4 : 6
        if (i % airMod === 0) {
          ctx.strokeStyle = 'rgba(241, 245, 249, 0.46)'
          ctx.lineWidth = 0.8
          ctx.beginPath()
          ctx.moveTo(px, py)
          ctx.lineTo(mcuX, mcuY)
          ctx.stroke()
        }
        ctx.fillStyle = i % 4 === 0 ? '#f59e0b' : '#cbd5e1'
        ctx.fillRect(px - 3, py - 2, 6, 4)
      }
    }

    const barY = h - statusH
    const airwires = sceneKind === 'pcb-place' ? 96 : sceneKind === 'pcb-57' ? 57 : 39
    ctx.fillStyle = '#121824'
    ctx.fillRect(leftW, barY, centerW, statusH)
    ctx.fillStyle = '#e2e8f0'
    ctx.font = '600 10.5px "SF Mono", monospace'
    ctx.fillText(
      `DRC 检查栏 | 入板元件: 70/70  |  未连接飞线: ${airwires} 条  |  短路提示: 6 处  |  t=${sourceTime.toFixed(1)}s`,
      leftW + 10,
      barY + 15,
    )

    const rightW = w - splitX
    ctx.fillStyle = '#181a20'
    ctx.fillRect(splitX, topH, rightW, h - topH)
    ctx.fillStyle = '#fca5a5'
    ctx.font = '9.5px monospace'
    ctx.fillText('env: /Users/apple/.keys/prod_token_98a1', splitX + 10, topH + 20)
    ctx.fillStyle = '#64748b'
    ctx.fillText('workspace: /Users/apple/client-nda/ring', splitX + 10, topH + 34)

    ctx.fillStyle = '#25334a'
    ctx.fillRect(splitX + 12, topH + 54, rightW - 22, 32)
    ctx.fillStyle = '#dbeafe'
    ctx.font = '10px -apple-system, sans-serif'
    ctx.fillText(
      sceneKind === 'pdf' ? '已截手册第8页天线净空，按此修改' : '继续，排入 70 个元件并收敛飞线',
      splitX + 20,
      topH + 74,
    )

    ctx.fillStyle = '#22252d'
    ctx.fillRect(splitX + 10, topH + 98, rightW - 20, 92)
    ctx.strokeStyle = 'rgba(59,130,246,0.35)'
    ctx.strokeRect(splitX + 10, topH + 98, rightW - 20, 92)
    ctx.fillStyle = '#e2e8f0'
    ctx.font = '600 10px -apple-system, sans-serif'
    ctx.fillText('Codex 电路改动待审阅：', splitX + 18, topH + 118)
    ctx.fillStyle = '#94a3b8'
    ctx.font = '9.5px -apple-system, sans-serif'
    ctx.fillText(`• 已排布 70 个封装，当前飞线 ${airwires} 条`, splitX + 18, topH + 136)
    ctx.fillStyle = '#16a34a'
    ctx.fillRect(splitX + 18, topH + 156, 64, 20)
    ctx.fillStyle = '#fff'
    ctx.font = '600 9.5px -apple-system, sans-serif'
    ctx.fillText('✓ 保留改动', splitX + 25, topH + 170)

    if (applyMask && state.frame.mask.enabled) {
      const m = state.frame.mask
      const mx = Math.round((m.left / 100) * w)
      const my = Math.round((m.top / 100) * h)
      const mw = Math.max(12, Math.round(((m.right - m.left) / 100) * w))
      const mh = Math.max(10, Math.round(((m.bottom - m.top) / 100) * h))
      for (let py = my; py < my + mh; py += 7) {
        for (let px = mx; px < mx + mw; px += 7) {
          ctx.fillStyle = (px + py) % 14 === 0 ? '#334155' : '#1f2937'
          ctx.fillRect(px, py, 7, 7)
        }
      }
    }
    ctx.restore()
  }

  function drawHardwareMacroFrame(ctx, x, y, w, h, t) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()

    const grad = ctx.createRadialGradient(x + w * 0.5, y + h * 0.45, 10, x + w * 0.5, y + h * 0.5, Math.max(w, h) * 0.7)
    grad.addColorStop(0, '#2d241c')
    grad.addColorStop(0.55, '#171516')
    grad.addColorStop(1, '#0b0c0f')
    ctx.fillStyle = grad
    ctx.fillRect(x, y, w, h)

    ctx.fillStyle = 'rgba(245, 158, 11, 0.16)'
    ctx.beginPath()
    ctx.arc(x + w * 0.78, y + h * 0.24, 30, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = '#1e2024'
    ctx.beginPath()
    ctx.ellipse(x + w * 0.5, y + h * 0.63, w * 0.36, h * 0.12, 0, 0, Math.PI * 2)
    ctx.fill()

    const cx = x + w * 0.5
    const cy = y + h * 0.47 + Math.sin(t * 2) * 2
    const rx = Math.min(w, h) * 0.27
    const ry = rx * 0.68

    ctx.strokeStyle = '#d6d3d1'
    ctx.lineWidth = 14
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, -0.12, 0, Math.PI * 2)
    ctx.stroke()

    ctx.strokeStyle = '#d97706'
    ctx.lineWidth = 6.5
    ctx.beginPath()
    ctx.ellipse(cx, cy + 2, rx * 0.9, ry * 0.88, -0.12, 0, Math.PI * 2)
    ctx.stroke()

    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2
      ctx.fillStyle = '#fde047'
      ctx.fillRect(cx + Math.cos(a) * rx * 0.92 - 3, cy + Math.sin(a) * ry * 0.9 - 2, 6, 4)
    }

    ctx.fillStyle = 'rgba(0,0,0,0.56)'
    ctx.fillRect(x + 10, y + 10, 158, 21)
    ctx.fillStyle = '#6ee7b7'
    ctx.font = '600 9.5px -apple-system, sans-serif'
    ctx.fillText('🔊 实拍 B · 竖屏原生原声', x + 16, y + 24)
    ctx.restore()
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
    lines.slice(0, 2).forEach((l, i) => ctx.fillText(l, centerX, startY + i * lineH))
    ctx.restore()
  }

  function drawStageCanvas() {
    const canvas = document.getElementById('stageCanvas')
    const stage = document.getElementById('pureStage')
    const hint = document.getElementById('stageHint')
    if (!canvas || !stage) return

    const ver = curVersion()
    if (ver.viewMode !== 'video') return
    const plat = PLATFORMS[ver.platform] || PLATFORMS.bilibili
    const aspect = plat.aspect

    const availW = Math.max(320, stage.clientWidth - 28)
    const availH = Math.max(210, stage.clientHeight - 20)

    let cssW, cssH
    if (!ver.clips.length || state.framingMode || state.rawCompare) {
      const ratio = state.framingMode || state.rawCompare ? 960 / 425 : 16 / 9
      cssW = Math.min(availW, availH * ratio)
      cssH = cssW / ratio
    } else if (aspect === '9:16') {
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
    canvas.classList.toggle('framing-cursor', state.framingMode)

    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cssW, cssH)

    // Empty newly initialized project state (View 5: no wizard, ready right away!)
    if (!ver.clips.length) {
      hint.classList.add('hidden')
      ctx.fillStyle = '#111319'
      ctx.fillRect(0, 0, cssW, cssH)
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.35)'
      ctx.setLineDash([6, 4])
      ctx.lineWidth = 1.6
      ctx.strokeRect(20, 20, cssW - 40, cssH - 40)
      ctx.setLineDash([])

      ctx.fillStyle = '#dbeafe'
      ctx.font = '600 15px -apple-system, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(`✓ 已直接创建工程目录：${curProject().dir}/`, cssW / 2, cssH / 2 - 22)
      ctx.fillStyle = '#94a3b8'
      ctx.font = '12px -apple-system, sans-serif'
      ctx.fillText('无起步向导页 · 点击左栏「素材 → + 添加」导入视频，或切至顶栏「☰ 大纲」先写主线', cssW / 2, cssH / 2 + 8)
      ctx.textAlign = 'left'
      return
    }

    const clip = ver.clips[ver.selectedClipIndex] || ver.clips[0]
    const sourceTime = clip.start + ver.playheadInClip

    if (clip.assetId === 'shot-b' && !state.framingMode) {
      hint.textContent = '✓ 素材级独立构图：B 实拍按竖屏原生比例呈现（不受录屏 A 分屏线切割）'
      hint.classList.remove('hidden')
    } else {
      hint.classList.add('hidden')
    }

    // Smartphone Shot B
    if (clip.assetId === 'shot-b' && !state.framingMode) {
      if (aspect === '9:16') {
        drawHardwareMacroFrame(ctx, 0, 0, cssW, cssH, sourceTime)
      } else {
        ctx.fillStyle = '#0c0d12'
        ctx.fillRect(0, 0, cssW, cssH)
        const vw = Math.round(cssH * (9 / 16))
        const vx = Math.round((cssW - vw) / 2)
        drawHardwareMacroFrame(ctx, vx, 0, vw, cssH, sourceTime)
      }
      drawCaptionCard(ctx, cssW, cssH, clip.subtitle)
      if (aspect === '9:16' && state.safeZone) drawSafeZone(ctx, cssW, cssH)
      return
    }

    // Studio Recording A
    drawStudioRawFrame(offCtx, offCanvas.width, offCanvas.height, sourceTime, clip.sceneKind, true)

    if (state.rawCompare) {
      ctx.drawImage(offCanvas, 0, 0, cssW, cssH)
      return
    }

    if (state.framingMode) {
      ctx.drawImage(offCanvas, 0, 0, cssW, cssH)
      const b = state.frame.box
      const bx = (b.left / 100) * cssW
      const by = (b.top / 100) * cssH
      const bw = ((b.right - b.left) / 100) * cssW
      const bh = ((b.bottom - b.top) / 100) * cssH
      const sx = (state.frame.split / 100) * cssW

      ctx.fillStyle = 'rgba(5, 7, 11, 0.65)'
      ctx.fillRect(0, 0, cssW, by)
      ctx.fillRect(0, by + bh, cssW, cssH - (by + bh))
      ctx.fillRect(0, by, bx, bh)
      ctx.fillRect(bx + bw, by, cssW - (bx + bw), bh)

      if (bx > 42) {
        ctx.fillStyle = '#fca5a5'
        ctx.font = '600 10px -apple-system, sans-serif'
        ctx.fillText('已裁除', 8, cssH / 2)
      }

      ctx.strokeStyle = '#38bdf8'
      ctx.lineWidth = 2
      ctx.strokeRect(bx, by, bw, bh)
      ctx.fillStyle = '#38bdf8'
      ;[
        [bx, by],
        [bx + bw, by],
        [bx, by + bh],
        [bx + bw, by + bh],
        [bx, by + bh / 2],
        [bx + bw, by + bh / 2],
      ].forEach(([hx, hy]) => ctx.fillRect(hx - 4, hy - 4, 8, 8))

      ctx.strokeStyle = '#60a5fa'
      ctx.setLineDash([5, 4])
      ctx.beginPath()
      ctx.moveTo(sx, by)
      ctx.lineTo(sx, by + bh)
      ctx.stroke()
      ctx.setLineDash([])

      ctx.fillStyle = '#1d4ed8'
      ctx.fillRect(sx - 44, by + 8, 88, 18)
      ctx.fillStyle = '#fff'
      ctx.font = '600 10px -apple-system, sans-serif'
      ctx.fillText(`⇄ 竖屏分界 ${state.frame.split.toFixed(0)}%`, sx - 38, by + 20)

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
        ctx.fillRect(mx, my + mh + 2, 114, 15)
        ctx.fillStyle = '#fde68a'
        ctx.font = '600 9px -apple-system, sans-serif'
        ctx.fillText('▓ 隐私打码框(可拖动)', mx + 5, my + mh + 13)
      }

      // Mini 9:16 live inset preview
      const pipW = 66
      const pipH = 116
      const pipX = 10
      const pipY = cssH - pipH - 10
      ctx.fillStyle = '#090a0f'
      ctx.fillRect(pipX, pipY, pipW, pipH)
      ctx.strokeStyle = 'rgba(56,189,248,0.7)'
      ctx.lineWidth = 1.2
      ctx.strokeRect(pipX, pipY, pipW, pipH)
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
        44,
      )
      ctx.drawImage(
        offCanvas,
        (state.frame.split / 100) * ow,
        (b.top / 100) * oh,
        ((b.right - state.frame.split) / 100) * ow,
        ((b.bottom - b.top) / 100) * oh,
        pipX + 2,
        pipY + 64,
        pipW - 4,
        46,
      )
      ctx.fillStyle = '#93c5fd'
      ctx.font = '600 8.5px -apple-system, sans-serif'
      ctx.fillText('9:16 联动预览', pipX + 6, pipY + 10)
      return
    }

    const ow = offCanvas.width
    const oh = offCanvas.height
    const b = state.frame.box

    if (aspect === '16:9') {
      ctx.fillStyle = '#090b10'
      ctx.fillRect(0, 0, cssW, cssH)
      const sx = (b.left / 100) * ow
      const sy = (b.top / 100) * oh
      const sw = ((b.right - b.left) / 100) * ow
      const sh = ((b.bottom - b.top) / 100) * oh
      const subH = 38
      const availVH = cssH - subH
      const sc = Math.min(cssW / sw, availVH / sh)
      ctx.drawImage(
        offCanvas,
        sx,
        sy,
        sw,
        sh,
        (cssW - sw * sc) / 2,
        (availVH - sh * sc) / 2,
        sw * sc,
        sh * sc,
      )
      drawCaptionCard(ctx, cssW, cssH, clip.subtitle)
    } else {
      ctx.fillStyle = '#090b10'
      ctx.fillRect(0, 0, cssW, cssH)
      const headH = 26
      ctx.fillStyle = '#11151e'
      ctx.fillRect(0, 0, cssW, headH)
      ctx.fillStyle = '#93c5fd'
      ctx.font = '600 10px -apple-system, sans-serif'
      ctx.fillText(`${curProject().title} · 上下同帧`, 10, 17)

      const midH = 46
      const topH = Math.round((cssH - headH - midH) * 0.52)
      const botH = cssH - headH - midH - topH
      const sy1 = (b.top / 100) * oh
      const sh1 = ((b.bottom - b.top) / 100) * oh

      const sx1 = (b.left / 100) * ow
      const sw1 = Math.max(20, ((state.frame.split - b.left) / 100) * ow)
      const sc1 = Math.min(cssW / sw1, topH / sh1)
      ctx.drawImage(
        offCanvas,
        sx1,
        sy1,
        sw1,
        sh1,
        (cssW - sw1 * sc1) / 2,
        headH + (topH - sh1 * sc1) / 2,
        sw1 * sc1,
        sh1 * sc1,
      )

      const midY = headH + topH
      ctx.fillStyle = '#151b28'
      ctx.fillRect(0, midY, cssW, midH)
      drawWrappedText(ctx, clip.subtitle, cssW / 2, midY + 18, cssW - 18, 14, '#f8fafc', '600 10px -apple-system, sans-serif')

      const sx2 = (state.frame.split / 100) * ow
      const sw2 = Math.max(20, ((b.right - state.frame.split) / 100) * ow)
      const sc2 = Math.min(cssW / sw2, botH / sh1)
      ctx.drawImage(
        offCanvas,
        sx2,
        sy1,
        sw2,
        sh1,
        (cssW - sw2 * sc2) / 2,
        midY + midH + (botH - sh1 * sc2) / 2,
        sw2 * sc2,
        sh1 * sc2,
      )

      if (state.safeZone) drawSafeZone(ctx, cssW, cssH)
    }
  }

  function drawCaptionCard(ctx, w, h, text) {
    if (!text) return
    const narrow = w < 360
    const barH = narrow ? 44 : 34
    const y = h - barH - 6
    ctx.save()
    ctx.fillStyle = 'rgba(13, 17, 26, 0.9)'
    ctx.fillRect(10, y, w - 20, barH)
    ctx.strokeStyle = 'rgba(255,255,255,0.15)'
    ctx.strokeRect(10, y, w - 20, barH)
    drawWrappedText(
      ctx,
      text,
      w / 2,
      y + (narrow ? 17 : 21),
      w - 30,
      14,
      '#f8fafc',
      narrow ? '600 10px -apple-system, sans-serif' : '600 11.5px -apple-system, sans-serif',
    )
    ctx.restore()
  }

  function drawSafeZone(ctx, w, h) {
    ctx.save()
    const rw = 36
    ctx.fillStyle = 'rgba(244, 63, 94, 0.2)'
    ctx.fillRect(w - rw - 4, h * 0.38, rw, h * 0.4)
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.65)'
    ctx.setLineDash([3, 3])
    ctx.strokeRect(w - rw - 4, h * 0.38, rw, h * 0.4)

    const bh = Math.round(h * 0.14)
    ctx.fillRect(4, h - bh - 4, w - 8, bh)
    ctx.strokeRect(4, h - bh - 4, w - 8, bh)
    ctx.setLineDash([])
    ctx.fillStyle = '#fecdd3'
    ctx.font = '600 9px -apple-system, sans-serif'
    ctx.fillText('平台控件安全区', 10, h - bh + 13)
    ctx.restore()
  }

  // ==================== DIRECT CANVAS DRAG (FRAMING & PRIVACY MASK) ====================

  let dragTarget = null
  let dragOrigin = { x: 0, y: 0, ml: 0, mt: 0, mw: 0, mh: 0 }

  function initCanvasDrag() {
    const canvas = document.getElementById('stageCanvas')
    canvas.addEventListener('mousedown', (e) => {
      if (!state.framingMode) return
      const rect = canvas.getBoundingClientRect()
      const px = ((e.clientX - rect.left) / rect.width) * 100
      const py = ((e.clientY - rect.top) / rect.height) * 100
      const m = state.frame.mask
      const b = state.frame.box

      if (m.enabled && px >= m.left && px <= m.right && py >= m.top && py <= m.bottom) {
        dragTarget = 'mask'
        dragOrigin = { x: px, y: py, ml: m.left, mt: m.top, mw: m.right - m.left, mh: m.bottom - m.top }
      } else if (Math.abs(px - state.frame.split) < 4.5) {
        dragTarget = 'split'
      } else if (Math.abs(px - b.left) < 5) {
        dragTarget = 'left'
      } else if (Math.abs(px - b.right) < 5) {
        dragTarget = 'right'
      } else {
        dragTarget = Math.abs(px - state.frame.split) < Math.abs(px - b.left) ? 'split' : 'left'
      }
    })

    window.addEventListener('mousemove', (e) => {
      if (!dragTarget || !state.framingMode) return
      const canvasEl = document.getElementById('stageCanvas')
      const rect = canvasEl.getBoundingClientRect()
      const px = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100))
      const py = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100))
      const b = state.frame.box

      if (dragTarget === 'left') {
        b.left = Math.max(0, Math.min(state.frame.split - 12, px))
      } else if (dragTarget === 'right') {
        b.right = Math.min(100, Math.max(state.frame.split + 12, px))
      } else if (dragTarget === 'split') {
        state.frame.split = Math.max(b.left + 12, Math.min(b.right - 12, px))
      } else if (dragTarget === 'mask') {
        const nl = Math.max(0, Math.min(100 - dragOrigin.mw, dragOrigin.ml + (px - dragOrigin.x)))
        const nt = Math.max(0, Math.min(100 - dragOrigin.mh, dragOrigin.mt + (py - dragOrigin.y)))
        state.frame.mask.left = nl
        state.frame.mask.right = nl + dragOrigin.mw
        state.frame.mask.top = nt
        state.frame.mask.bottom = nt + dragOrigin.mh
      }
      renderTabTopbar()
      drawStageCanvas()
    })

    window.addEventListener('mouseup', () => {
      dragTarget = null
    })
  }

  // ==================== PLAYBACK ENGINE ====================

  let lastTick = 0
  function togglePlay() {
    const ver = curVersion()
    if (!ver.clips.length) return
    state.playing = !state.playing
    if (state.playing) {
      lastTick = performance.now()
      requestAnimationFrame(stepPlay)
    }
    renderMultiTrackTimeline()
    requestAnimationFrame(drawAudioWaveforms)
  }

  function stepPlay(now) {
    if (!state.playing) return
    const ver = curVersion()
    if (ver.viewMode !== 'video' || !ver.clips.length) {
      state.playing = false
      return
    }
    const dt = Math.min(0.1, (now - lastTick) / 1000)
    lastTick = now
    const cur = ver.clips[ver.selectedClipIndex]
    ver.playheadInClip += dt
    let crossed = false
    if (ver.playheadInClip >= cur.duration) {
      crossed = true
      if (ver.selectedClipIndex + 1 < ver.clips.length) {
        ver.selectedClipIndex += 1
        ver.playheadInClip = 0
      } else {
        ver.selectedClipIndex = 0
        ver.playheadInClip = 0
        state.playing = false
      }
    }

    if (crossed || !state.playing) {
      renderMultiTrackTimeline()
      renderRightAgent()
      requestAnimationFrame(drawAudioWaveforms)
    } else {
      const total = Math.max(10, totalDuration(ver))
      const curSec = Math.min(total, globalPlayhead(ver))
      const pct = curSec / total
      const line = document.getElementById('mtPlayheadLine')
      const txt = document.getElementById('mtTimeText')
      const pill = document.getElementById('composerAnchorPill')
      if (line) line.style.left = `calc(106px + (100% - 106px) * ${pct.toFixed(4)})`
      if (txt) txt.textContent = `${fmtTime(curSec)} / ${fmtTime(total)}`
      if (pill) pill.textContent = `📍 ${ver.name} [视频] · #${ver.selectedClipIndex + 1} (${fmtTime(curSec)})`
    }
    drawStageCanvas()
    if (state.playing) requestAnimationFrame(stepPlay)
  }

  // ==================== BOOTSTRAP ====================

  function renderAll() {
    renderProtoBar()
    renderLeftSidebar()
    renderWorkbenchTabs()
    renderTabTopbar()
    renderVideoMode()
    renderRightAgent()
  }

  function initEvents() {
    document.getElementById('btnFoldNav').addEventListener('click', () => {
      state.navExpanded = !state.navExpanded
      renderLeftSidebar()
    })
    document.getElementById('btnAllFeatures').addEventListener('click', () => {
      state.navExpanded = !state.navExpanded
      renderLeftSidebar()
    })
    document.getElementById('btnToggleSidebar').addEventListener('click', () => {
      document.getElementById('leftSidebar').classList.toggle('hidden')
      requestAnimationFrame(() => {
        drawStageCanvas()
        drawAudioWaveforms()
      })
    })

    const sendChat = () => {
      const inp = document.getElementById('agentInput')
      const txt = inp.value.trim()
      if (!txt) return
      const ver = curVersion()
      const anchor = document.getElementById('composerAnchorPill').textContent
      state.messages.push({ role: 'user', anchor, text: txt })
      inp.value = ''

      if (ver.viewMode === 'outline') {
        ver.outlineSource = 'manual'
        if (ver.chapters[0]) ver.chapters[0].title = ver.chapters[0].title + '（已按要求调整）'
        state.messages.push({
          role: 'agent',
          trace: `✓ 已同步修改「${ver.name}」大纲结构`,
          text: '已按你的要求更新当前 Tab 的大纲章节与口播文案，切回「▶ 视频」即可查看对应时间轴。',
        })
      } else {
        state.messages.push({
          role: 'agent',
          trace: `✓ 已更新「${ver.name}」时间轴与音轨包络`,
          text: '已对当前版本 Tab 完成调整，保留了锁定片段并重新对齐了 A1/A2 音轨避让区间。',
        })
      }
      renderAll()
    }

    document.getElementById('btnSendAgent').addEventListener('click', sendChat)
    document.getElementById('agentInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        sendChat()
      }
    })

    window.addEventListener('resize', () => {
      if (curVersion().viewMode === 'video') {
        drawStageCanvas()
        drawAudioWaveforms()
      }
    })

    initCanvasDrag()
  }

  window.addEventListener('DOMContentLoaded', () => {
    initEvents()
    applyProtoView(1)
  })
})()
