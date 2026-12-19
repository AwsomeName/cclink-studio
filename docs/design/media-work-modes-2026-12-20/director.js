// 新建 → 分镜提案 → 单镜候选 → 整片。原型仅在本标签中运行。
const Director = (() => {
  const sample =
    '为「折光 One」做一条智能眼镜短片。先展示整副眼镜，再推近镜框细节，最后环绕产品，定格品牌名。'
  const styles = Object.keys(Cut.palettes),
    moves = ['环绕', '推进', '横移', '拉远']
  const steps = ['创作要求', '确认分镜', '逐镜生成', '合成成片']
  const blank = () => ({
    name: '折光 One · 新品短片',
    subject: '折光 One',
    brief: sample,
    count: 3,
    length: 15,
    style: styles[0],
    ratio: '16:9',
    image: '',
    filename: '',
    audience: '科技产品爱好者',
  })
  let draft = null,
    urls = new Map(),
    busy = null
  const isNew = () => !!draft
  const current = () => draft || job()
  const enabled = () => !!draft || !!job().ai
  const shot = (j) => j.shots[j.sel]
  const models = {
    wan: ['万相 3.0', '图生视频', '选一张产品图作首帧。外观描述随提示词带入。'],
    pair: ['双图模型', '概念演示', '同时使用定妆图和本镜角度图。请选另一张同款图。'],
    dream: ['即梦 3.0 Pro', '文字空镜', '仅用于无产品的氛围镜。只传文字，支持 5 或 10 秒。'],
    still: ['原图运镜', '本地保真', '保留照片原貌，只做平移或缩放。不会请求生成模型。'],
  }
  const builtin = '深色圆角方框、深色镜片，两侧外角各一颗圆形传感器，宽镜腿，无可见文字。'
  const fromPhoto = '以定妆图为准，保留轮廓比例、材质、配色和标识位置。'
  const defaults = (j) => ({
    model: 'wan',
    look: j.looks.length,
    ref: 0,
    negative: '避免形变、增减部件、改变配色和添加文字。',
  })
  function initLook(j) {
    if (j.looks) return
    j.looks = [{ text: j.image ? fromPhoto : builtin, refs: baseRefs(j.image, j.filename) }]
    for (const s of j.shots || []) {
      Object.assign(s, defaults(j))
      s.pick = null
      delete s.preview
    }
    if (j.page === 3) j.page = 2
  }
  function baseRefs(img, name) {
    return img
      ? [{ name, img }]
      : [
          { name: '正面', angle: 0 },
          { name: '侧面', angle: 0.95 },
          { name: '细节', angle: -0.36, scale: 1.52 },
        ]
  }
  const lookAt = (j, s) => j.looks[s.look - 1]
  const product = (s) => s.model !== 'dream'
  const modelName = (s) => models[s.model]?.[0] || s.engine
  const viewAt = (j, s) => lookAt(j, s)?.refs[s.ref]
  const usedRefs = (j, s) => (!product(s) ? [] : s.model === 'pair' && s.ref ? [0, s.ref] : [s.ref])
  const refNames = (j, s) =>
    usedRefs(j, s)
      .map((i) => lookAt(j, s).refs[i].name)
      .join(' + ') || '无参考图'
  const constraints = (j, s) =>
    product(s) ? j.subject + ' · ' + lookAt(j, s).text : '纯环境空镜，不出现产品或人物。'
  const compiled = (j, s) =>
    [
      constraints(j, s),
      s.prompt.trim(),
      s.motion + '，' + s.style + '，' + j.ratio + '，' + s.sec + ' 秒。',
      s.negative.trim() ? '限制条件　' + s.negative.trim() : '',
    ]
      .filter(Boolean)
      .join('\n')
  const config = ['model', 'ref', 'look', 'negative', 'prompt', 'motion', 'style', 'engine', 'sec']
  const snapshot = (s) => Object.fromEntries(config.map((k) => [k, s[k]]))
  const fingerprint = (s) => JSON.stringify(snapshot(s))
  function issueFor(j, s) {
    if (!s.prompt.trim()) return '请填写本镜画面提示词。'
    if (s.model === 'still' && /环绕|旋转/.test(s.prompt))
      return '原图运镜无法旋转产品，请改写提示词或切换模型。'
    if (s.model === 'pair' && !s.ref) return '还缺一张角度图。请选择侧面、细节或导入同款图。'
    if (!product(s) && ![5, 10].includes(s.sec)) return '此模型只支持 5 秒或 10 秒，请调整时长。'
    if (
      !product(s) &&
      [j.subject, '镜框', '镜腿', '眼镜', '展示产品'].some((x) => s.prompt.includes(x))
    )
      return '空镜不带产品参考。请移除产品描述或改用图生视频。'
    if (
      product(s) &&
      /(?:换成|改为|改成|变成)(?:红色|白色|金色|银色|圆形|圆框|其他款|另一款)|新增镜头孔|更换标识/.test(
        s.prompt,
      )
    )
      return '画面要求可能改变外观。请先移除改款指令，或统一修订全片定妆。'
    return ''
  }
  function thumb(ref) {
    if (ref.img) return `<img alt="${E(ref.name)}" src="${ref.img}">`
    const el = document.createElement('canvas')
    el.width = 416
    el.height = 234
    Cut.render(
      el.getContext('2d'),
      416,
      234,
      { style: '极夜蓝', motion: '静止', fixed: true, view: ref.angle, scale: ref.scale },
      0,
      false,
    )
    return `<img src="${el.toDataURL('image/jpeg', 0.88)}" alt="${E(ref.name)}">`
  }
  function renderSpec(j, s) {
    if (!s.model) return { ...s, image: s.engine === '参考图动画' ? j.image : null }
    const ref = viewAt(j, s)
    return {
      ...s,
      empty: !product(s),
      fixed: s.model === 'still',
      image: ref?.img,
      view: ref?.angle ?? 0,
      scale: ref?.scale || 1,
    }
  }
  function refCard(j, s, i) {
    const entry = lookAt(j, s).refs[i]
    return B(
      'aiRef:' + i,
      thumb(entry) + '<span class="crop">' + E(!i ? '定妆图' : entry.name) + '</span>',
      '',
      'refChoice ' + active(s.ref, i),
      s.model === 'pair' && !i,
    )
  }
  function inspector(j, s) {
    const look = lookAt(j, s),
      error = issueFor(j, s)
    return `<div class="panelhead"><b>${I('video')} 第 ${j.sel + 1} 镜 · 生成设置</b><small>${j.ratio}　${s.sec} 秒</small></div>
    <section class="stack shotForm">
    <label>视频生成模型<select data-ai="model">${Object.entries(models)
      .map(
        ([id, m]) =>
          `<option value="${id}" ${s.model === id ? 'selected' : ''}>${m[0]}　·　${m[1]}</option>`,
      )
      .join('')}</select></label>
    <small>${models[s.model][2]}</small>
    ${
      product(s)
        ? `<div class="identity"><div class="line"><b>${I('lock', 14)} 全片定妆 V${s.look}</b>${B('aiLook', '查看与修改', '', 'link')}</div>
    <div class="idBody">${thumb(look.refs[0])}<div><b>${E(j.subject)}</b><small>${E(look.text)}</small></div></div></div>
    <div><div class="line"><b>${s.model === 'pair' ? '本镜角度图 · 另选 1 张' : s.model === 'still' ? '本镜原图' : '本镜首帧 · 选 1 张'}</b>${B('aiRefUpload', '导入同款图', 'plus', 'link')}</div>
    <div class="refGrid">${look.refs.map((_, i) => refCard(j, s, i)).join('')}</div>
    <input hidden style="display:none" id="viewUpload" type="file" accept="image/png,image/jpeg,image/webp"></div>`
        : '<div class="note">本镜只生成光影背景。切回产品模型可恢复原设置。</div>'
    }
    ${error ? '<div class="warning">' + E(error) + '</div>' : ''}
    <div><div class="line"><b>本镜提示词</b>${B('aiPreview', '查看完整输入', 'list', 'link')}</div>${area('prompt', s.prompt, 3)}
    <div class="row quick">${B('aiEdit:0', '改为暖光', '', 'chip')}${B('aiEdit:1', '环绕展示', '', 'chip', s.model === 'still')}${B('aiEdit:2', '强调细节', '', 'chip')}</div></div>
    <label>避免出现${area('negative', s.negative, 2, 140)}</label>
    <div class="pair"><label>运镜${sel('motion', s.model === 'still' ? moves.slice(1) : moves, s.motion)}</label><label>时长（秒）${number('sec', s.sec, 2, 10)}</label></div>
    <label>光线风格${sel('style', styles, s.style)}</label>
    <label>字幕 · 仅用于合成${field('sub', s.sub, 36)}</label>
    <small>模型能力为方案模拟。仅在本地预演运镜和光线，文字限制需人工核对。</small> </section>`
  }
  function inputDialog(j, s, runNow) {
    const problem = issueFor(j, s)
    dialog(
      (runNow ? '生成' : '完整输入 · ') + '第 ' + (j.sel + 1) + ' 镜',
      `<div class="line"><b>${modelName(s)} · ${models[s.model][1]}</b><small>${s.sec} 秒 · ${j.ratio}</small></div>
    ${
      usedRefs(j, s)
        .map(
          (i, k) =>
            `<div class="refLine">${thumb(lookAt(j, s).refs[i])}<div><b>${s.model === 'pair' ? (k ? '角度参考' : '产品定妆') : s.model === 'still' ? '原图' : '首帧'}</b><p>${E(lookAt(j, s).refs[i].name)}</p></div></div>`,
        )
        .join('') || '<p>纯文字空镜 · 不使用图片</p>'
    }
    <b>${s.model === 'still' ? '本地运镜说明' : '最终提示词'}</b><div class="box promptFull">${E(compiled(j, s))}</div>
    ${problem ? '<div class="warning">' + E(problem) + '</div>' : ''}
    ${s.model === 'pair' ? '<p class="note">双图为输入方案演示。样片用角度图预演运镜，定妆图用于人工比对，不做多图融合。</p>' : ''}
    <small>离线演示 · 0 元 · 不上传。仅新增本镜候选，保留已采用版本。字幕与配乐在合成时添加。</small>`,
      B('close', '返回编辑') + B('aiRun', '生成 1 条', 'video', 'primary', !!problem),
    )
  }
  let pendingImage = null
  async function readRef(file) {
    const img = await createImageBitmap(file)
    const c = document.createElement('canvas'),
      scale = Math.min(1, 960 / Math.max(img.width, img.height))
    c.width = Math.max(1, Math.round(img.width * scale))
    c.height = Math.max(1, Math.round(img.height * scale))
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
    img.close()
    const ref = { name: file.name, img: c.toDataURL('image/webp', 0.85) }
    await Cut.loadImage(ref.img)
    return ref
  }
  function lookDialog(j) {
    pendingImage = null
    const look = j.looks.at(-1),
      affected = j.shots.map((x, i) => (product(x) ? pad(i + 1) : '')).filter(Boolean)
    dialog(
      '全片产品定妆 · V' + j.looks.length,
      `<div class="setup"><div class="stack"><b>${E(j.subject)} · 产品主图</b><div class="largeImage" id="lookPhoto">${thumb(look.refs[0])}</div>
    <label>更换定妆图<input id="lookUpload" type="file" accept="image/png,image/jpeg,image/webp"></label></div>
    <div class="stack"><label>所有产品镜头必须保持${''}<textarea id="traits" rows="5" maxlength="180">${E(look.text)}</textarea></label>
    <small>建议写清轮廓、材质、颜色、标识与关键部件。每次生成都会带入这段描述。上传新产品时请同步修改。</small>
    <div class="warning">保存后，第 ${affected.join('、')} 镜将使用新定妆，旧候选和成片仍可回看。已采用的产品镜头需要重做。换主图会重置角度图，空镜不变。</div></div></div>
    <p id="lookError" class="warn"></p>`,
      B('close', '取消') +
        B('aiLookSave', '保存为全片 V' + (j.looks.length + 1), 'lock', 'primary'),
      true,
    )
  }
  function changeLook(j) {
    const prev = j.looks.at(-1),
      text = $('#traits').value.trim()
    if (!text || (!pendingImage && text === prev.text)) {
      $('#lookError').textContent = text ? '请先修改主图或外观描述。' : '请填写需要保持的特征。'
      return
    }
    const refs = pendingImage ? [pendingImage] : [...prev.refs]
    j.looks.push({ text, refs })
    for (const s of j.shots)
      if (product(s)) {
        s.look = j.looks.length
        if (pendingImage) s.ref = 0
      }
    modal.close()
    draw()
    toast('全片定妆已更新，旧定妆的候选仅供回看')
  }
  function modelChange(j, s, m) {
    if (m === s.model) return
    if (s.model === 'pair' && s.ref && ['wan', 'still'].includes(m)) {
      draw()
      return dialog(
        '本镜改用一张图？',
        '<p>' +
          models[m][0] +
          ' 只使用一张图片。请选择保留哪一张，定妆描述仍会沿用。所有图片都留在工作中。</p><div class="pair">' +
          [0, s.ref]
            .map((i) =>
              B(
                'aiSingle:' + m + '-' + i,
                thumb(lookAt(j, s).refs[i]) +
                  '<span>' +
                  E(i ? lookAt(j, s).refs[i].name : '定妆图') +
                  '</span>',
                '',
                'refChoice',
              ),
            )
            .join('') +
          '</div>',
        B('close', '保留双图'),
      )
    }
    if (m === 'dream') {
      draw()
      return dialog(
        '将本镜改为纯文字空镜？',
        `<p>即梦 3.0 Pro 的演示配置只接收文字。第 ${j.sel + 1} 镜将移除产品画面、定妆要求与参考图，换成光影空镜提示词。</p><p>本镜字幕保留。切回产品模型可找回原参数，其他镜头不变。</p>`,
        B('close', '保留产品镜头') + B('aiEmpty', '改为空镜', '', 'primary'),
      )
    }
    if (!product(s)) {
      Object.assign(s, s.productDraft || defaults(j))
      if (s.look !== j.looks.length) {
        s.look = j.looks.length
        s.ref = 0
      }
    }
    s.model = m
    if (m === 'still' && s.motion === '环绕') {
      s.motion = '推进'
      s.prompt = s.prompt.replaceAll('环绕', '推进').replaceAll('旋转', '推进')
      toast('原图运镜不旋转产品，本镜已切换为推进')
    }
    draw()
  }
  function continuity(j) {
    const look = j.looks.at(-1)
    dialog(
      '全片外观核对 · 定妆 V' + j.looks.length,
      `<div class="refLine contactHead">${thumb(look.refs[0])}<div><b>${E(j.subject)}</b><p>${E(look.text)}</p><small>只显示当前采用版。点击任一行，回到该镜头调整。</small></div></div>
      <div class="contactSheet">
      <div class="contactRow"><small>镜头 / 来源</small><small>首帧</small><small>中帧</small><small>尾帧</small></div>
      ${j.shots
        .map((s, i) => {
          const v = valid(s)
          return B(
            'aiReturn:' + i,
            `<div><b>${pad(i + 1)} · ${E(s.title)}</b><small>${v ? modelName(v) + ' · V' + v.id : '待生成或采用'}</small><small>${v ? (product(v) ? '定妆 V' + v.look + ' · ' + E(refNames(j, v)) : '纯文字空镜') : ''}</small></div>` +
              (v
                ? [0, 1, 2]
                    .map((k) => `<canvas data-contact="${i}" data-frame="${k}"></canvas>`)
                    .join('')
                : '<small>去处理 →</small>'),
            '',
            'contactRow',
          )
        })
        .join('')}</div>`,
      B('close', '返回工作台', '', 'primary'),
      true,
    )
    modal.classList.add('reviewDialog')
    modal.querySelectorAll('[data-contact]').forEach((c) => {
      const v = valid(j.shots[+c.dataset.contact])
      c.width = j.ratio === '9:16' ? 360 : 640
      c.height = j.ratio === '9:16' ? 640 : 360
      Cut.render(
        c.getContext('2d'),
        c.width,
        c.height,
        renderSpec(j, v),
        [0, 0.5, 1 - 1 / (20 * v.sec)][+c.dataset.frame],
        false,
      )
    })
  }
  function review(j, s, v) {
    const prev = j.shots.slice(0, j.sel).filter(product).map(valid).filter(Boolean).at(-1)
    const restored = v.spec !== fingerprint(s)
    const frames = product(v)
      ? [['定妆 V' + v.look, null], ...(prev ? [['上一产品镜 · 尾帧', prev, 1]] : [])]
      : []
    frames.push(['首帧', v, 0], ['中帧', v, 0.5], ['尾帧', v, 1])
    const stale = product(v) && v.look !== j.looks.length
    dialog(
      '核对第 ' + (j.sel + 1) + ' 镜 · V' + v.id,
      `<div class="line"><b>${modelName(v)} · ${E(refNames(j, v))}</b><small>${v.motion} · ${v.sec} 秒</small></div>
    <div class="checkFrames" style="--n:${frames.length}">${frames.map(([name, x], i) => `<div>${x ? `<canvas id="still${i}" width="${j.ratio === '9:16' ? 360 : 640}" height="${j.ratio === '9:16' ? 640 : 360}"></canvas>` : thumb(lookAt(j, v).refs[0])}<small>${name}</small></div>`).join('')}</div>
    <div class="checkMovie">${urls.has(v.uid) ? `<video src="${urls.get(v.uid)}" controls playsinline muted autoplay loop></video>` : ''}
    <div class="stack"><b>${product(v) ? '对照定妆图逐项核对' : '检查空镜内容'}</b><p>${E(constraints(j, v))}</p>
    ${(product(v) ? ['轮廓与部件无变形', '配色、材质与标识一致'] : ['画面没有产品或人物']).map((t) => `<label class="row"><input type="checkbox" data-review>${t}</label>`).join('')}
    <small>由你判断，原型不做图像识别。${restored ? '采用时会恢复此候选的本镜设置。' : ''}</small></div></div>
    ${stale ? '<div class="warning">全片定妆已更新，旧候选不能采用。请按新定妆重做本镜。</div>' : ''}`,
      B('aiReject', '有问题，返回调整', '', 'outline') +
        (!stale
          ? B(
              'aiApprove',
              restored ? '恢复并采用 V' + v.id : '确认采用 V' + v.id,
              'check',
              'primary',
              true,
            )
          : ''),
      true,
    )
    modal.classList.add('reviewDialog')
    frames.forEach(([, x, t], i) => {
      if (!x) return
      const c = $('#still' + i)
      Cut.render(
        c.getContext('2d'),
        c.width,
        c.height,
        renderSpec(j, x),
        t === 1 ? 1 - 1 / (20 * x.sec) : t,
        false,
      )
    })
  }
  function ready(j, s, v) {
    return !!v?.model && (!product(v) || v.look === j.looks.length)
  }
  function openExample() {
    const existing = state.jobs.find((x) => x.shotDemo)
    if (existing) {
      draft = null
      existing.page = existing.confirmed ? 2 : 1
      return switchTo(existing.id)
    }
    draft = { ...blank(), shotDemo: true }
    state.startedDirector = true
    create()
    const j = job()
    j.page = 2
    j.confirmed = true
    j.sel = 1
    const s = shot(j)
    s.model = 'pair'
    s.ref = 2
    draw()
  }

  const valid = (s) =>
    s.versions.find((x) => x.reviewed && x.id === s.pick && x.spec === fingerprint(s))
  const count = (j) => j.shots.filter(valid).length
  const done = (j) => j.confirmed && count(j) === j.shots.length
  const movieKey = (j) =>
    JSON.stringify([j.music, j.fade, j.captions, j.shots.map((s) => [s.id, valid(s)?.id, s.sub])])
  const latest = (j) => j.movies.findLast((m) => m.key === movieKey(j))
  const status = (j) =>
    latest(j) && done(j)
      ? '成片 V' + latest(j).id
      : !j.confirmed
        ? '待定稿'
        : count(j) + '/' + j.shots.length + ' 镜'
  const options = (arr, k) =>
    opt(
      arr.map((x) => [x, x]),
      k,
    )
  const field = (k, v, len = 48) => `<input data-ai="${k}" maxlength="${len}" value="${E(v)}">`
  const area = (k, v, rows = 3, len = 250) =>
    `<textarea data-ai="${k}" rows="${rows}" maxlength="${len}">${E(v)}</textarea>`
  const sel = (k, arr, val) => `<select data-ai="${k}">${options(arr, val)}</select>`
  const flag = (k, str, val) =>
    `<label class="row"><input data-ai="${k}" type="checkbox" ${val ? 'checked' : ''}>${str}</label>`
  const number = (k, n, min, max) =>
    `<input type="number" data-ai="${k}" min="${min}" max="${max}" value="${n}">`
  function canvas(n, cls = '') {
    return `<canvas class="${cls}" data-shot="${n}" width="480" height="270"></canvas>`
  }
  function setup() {
    draft = blank()
    stop()
    render()
  }
  function makeShot(j, i, n, sec) {
    const scenes = j.brief
      .replace(/(?:做|制作|生成)?(?:一条|一个)?\d+\s*秒/g, '')
      .split(/[。！；;，,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const hints = scenes.filter((x) =>
      /展示|旋转|特写|侧面|镜头|环绕|推近|开场|定格|结尾|先|再|最后|拉远|横移|品牌/.test(x),
    )
    const lines = hints.length >= 2 ? hints : scenes
    if (lines.length > n) lines.splice(n - 1, lines.length, lines.slice(n - 1).join('，'))
    const line =
      lines[i] ||
      ['产品轮廓从暗处亮起', '特写边缘与精细连接', '从侧面看主体的流线', '拉远展示完整产品'][i % 4]
    const move = /推进|推近|特写/.test(line)
      ? '推进'
      : /横移|侧面/.test(line)
        ? '横移'
        : /拉远|远景/.test(line)
          ? '拉远'
          : /环绕/.test(line)
            ? '环绕'
            : /整副|全貌|完整产品/.test(line)
              ? '拉远'
              : moves[i % 4]
    const style = /暖光|橙色|暖色|日落/.test(line)
      ? styles[1]
      : /冷蓝|蓝色|蓝光/.test(line)
        ? styles[0]
        : /绿色|松石/.test(line)
          ? styles[2]
          : /紫色|紫光/.test(line)
            ? styles[3]
            : j.style
    const title =
      i === 0 ? '开场亮相' : i === n - 1 ? '品牌收尾' : move === '推进' ? '细节特写' : '侧面轮廓'
    return {
      id: ++j.serial,
      ...defaults(j),
      title,
      sec,
      style,
      motion: move,
      engine: j.image ? '参考图动画' : '概念模型',
      prompt:
        line.replace(/^(先|再|然后|最后)/, '') +
        '。' +
        (i === 0
          ? '主体完整入画，背景简洁。'
          : i === n - 1
            ? '主体停稳，留出标题空间。'
            : '焦点落在产品边缘，背景柔和虚化。'),
      sub:
        i === n - 1
          ? j.subject
          : i === 0
            ? j.subject + ' · 初见'
            : line
                .replace(/^(再|然后|最后)?(推近|推进|横移|拉远|特写|展示|环绕|拍摄)*/, '')
                .slice(0, 20) || title,
      versions: [],
      pick: null,
    }
  }
  function buildBoard(j) {
    initLook(j)
    const n = j.count,
      base = Math.floor(j.length / n)
    j.shots = Array.from({ length: n }, (_, i) =>
      makeShot(j, i, n, base + (i < j.length % n ? 1 : 0)),
    )
    j.sel = 0
    j.confirmed = false
    j.page = 1
    j.boardRev++
  }
  function create() {
    const x = draft
    if (!x.name.trim() || !x.brief.trim() || !x.subject.trim())
      return toast('请填写名称、主体和创作要求')
    if (x.length < 2 * x.count || x.length > 10 * x.count)
      return toast('每镜支持 2–10 秒，请调整时长或镜数')
    const j = {
      ...x,
      ai: true,
      kind: 'video',
      id: state.next++,
      serial: 0,
      movies: [],
      music: true,
      captions: true,
      fade: true,
      boardRev: 0,
    }
    buildBoard(j)
    draft = null
    state.jobs.push(j)
    switchTo(j.id)
  }
  function side(j) {
    const a = job()
    return `<aside class="side director">
 <div class="eyebrow">工作模式</div>
 ${Object.keys(names)
   .map((k) =>
     B(
       'mode:' + k,
       names[k] + `<span class="count">${state.jobs.filter((x) => x.kind === k).length}</span>`,
       k,
       'nav ' + active(k, 'video'),
     ),
   )
   .join('')}
 <div class="divide"></div><div class="line section"><b>视频创作</b>${K('new', 'plus', '新建视频工作')}</div>
 ${B('new', '新建工作', 'plus', 'new ' + (draft ? 'selected' : ''))}
 ${state.jobs
   .filter((x) => x.kind === 'video')
   .slice()
   .reverse()
   .map((x) =>
     B(
       'work:' + x.id,
       `<span class="crop">${E(x.name)}</span><small>${x.ai ? status(x) : '剪辑'}</small>`,
       'pin',
       'work ' + (!draft && a.id === x.id ? 'selected' : ''),
     ),
   )
   .join('')}
 <div class="divide"></div>
 ${
   draft
     ? `<div class="eyebrow">示例工程</div><div class="decknote">已有作品可继续剪辑。开始新工作后，会在顶部固定一个独立标签。</div>`
     : `<div class="line section"><b>镜头清单</b><small>${count(j)} / ${j.shots.length} 已采用</small></div>
 ${j.shots.map((s, i) => B('aiShot:' + i, `${canvas(i)}<span class="crop"><b>${pad(i + 1)}　${E(s.title)}</b><small class="${valid(s) ? 'ok' : ''}">${s.sec}s · ${valid(s) ? '采用 V' + s.pick : s.pick ? '需重做' : s.versions.length ? '待选择' : '未生成'}</small></span>`, '', 'asset ' + active(j.sel, i))).join('')}
 <div class="divide"></div>${j.page === 2 ? B('aiContinuity', '全片外观核对', 'layers', 'nav') : ''}${B('aiHistory', '成片记录 · ' + j.movies.length, 'clock', 'nav')}`
 }
 <div class="push"></div>${B('aiHelp', '体验指引', 'help', 'nav subtle')}</aside>`
  }
  function form(j) {
    return `<div class="scroll brief"><div class="brief-inner stack">
 <div class="eyebrow">视频创作　/　新建工作</div><h1>想做一条什么样的视频？</h1>
 <p>写下画面和节奏，先让 AI 拆成镜头。你确认分镜后，再逐镜生成。</p>
 <div class="pair"><label>作品名称${field('name', j.name, 34)}</label><label>主角 / 产品名${field('subject', j.subject, 22)}</label></div>
 <label>创作要求${area('brief', j.brief, 4, 500)}</label>
 <div class="row">${B('aiSample:0', '新品亮相', '', 'chip')}${B('aiSample:1', '暖色细节片', '', 'chip')}${B('aiSample:2', '竖屏预告', '', 'chip')}</div>
 <div class="pair"><label>目标观众${field('audience', j.audience, 32)}</label><label>画面风格${sel('style', styles, j.style)}</label></div>
 <div class="trio"><label>画幅${sel('ratio', ['16:9', '9:16'], j.ratio)}</label><label>总时长（秒）${number('length', j.length, 4, 60)}</label><label>镜头数${number('count', j.count, 2, 6)}</label></div>
 <div class="refbox"><div><b>全片定妆图</b><small>${j.image ? E(j.filename) : '可选 · 各镜共用，之后可补充同款角度图'}</small></div>
 <input hidden style="display:none" id="aiUpload" type="file" accept="image/jpeg,image/webp,image/png">
 ${j.image ? B('aiRemove', '移除', 'close', 'outline') : B('aiImport', '选择图片', 'image', 'outline')}</div>
 </div></div>
 <div class="footline">${B('aiCancel', '取消')}<div class="push"></div>${B('aiCreate', '开始工作并生成分镜', 'agent', 'primary')}</div>`
  }
  function intro(j) {
    return `<div class="panelhead"><b>${I('agent')} 创作助手</b><small>离线演示</small></div>
 <section class="stack">${canvas(0, 'cover')}<div class="line"><b>${E(j.subject)}</b><small>${j.ratio} · ${j.length} 秒</small></div><p>${j.image ? '将以你选择的图片制作运镜动画。' : '预览使用原创眼镜概念模型。换其他产品时，可以选一张自己的参考图。'}</p></section>
 <section class="stack"><b>接下来怎么做</b>
 ${['先看分镜，改文字、运镜和时长', '逐镜试做，对比候选并采用', '配字幕与音乐，合成并下载 MP4'].map((s, i) => `<div class="instruction"><span>${i + 1}</span>${s}</div>`).join('')}
 <p class="note">本地规则模拟 AI，按句子和关键词拆镜。镜数与时长以表单为准。无需登录，不上传素材，不计费。</p></section>`
  }
  function board(j) {
    return `<div class="scroll brief sceneList"><div class="line"><div><h2>分镜提案 · 第 ${j.boardRev} 版</h2><small>${j.shots.length} 镜　/　${total(j.shots)} 秒　/　${j.ratio}</small></div>${B('aiRevise', '修改要求', 'agent', 'outline')}</div>
 <p class="briefCopy">面向${E(j.audience)} · ${E(j.brief)}</p>
 ${j.shots.map((s, i) => B('aiShot:' + i, `${canvas(i)}<div><div class="line"><b>${pad(i + 1)}　${E(s.title)}</b><small>${time(startAt(j, i))} – ${time(startAt(j, i + 1))}</small></div><p>${E(s.prompt)}</p><small>字幕　${E(s.sub) || '无'}</small><div class="row"><span class="tag">${s.motion} · ${s.sec} 秒</span><small>${modelName(s)}${valid(s) ? ' · 已采用 V' + s.pick : ''}</small></div></div>`, '', 'sceneRow ' + active(i, j.sel))).join('')}
 ${B('aiAdd', '添加镜头', 'plus', 'outline', j.shots.length >= 6)}
 </div><div class="footline"><span class="${total(j.shots) !== j.length ? 'warn' : 'subtle'}">${total(j.shots) === j.length ? '总时长符合要求' : '目标 ' + j.length + ' 秒，确认后按 ' + total(j.shots) + ' 秒制作'}</span><div class="push"></div>${B('aiConfirm', '确认分镜，逐镜生成', 'arrow', 'primary')}</div>`
  }
  function settings(j) {
    if (j.page === 2) return inspector(j, shot(j))
    const s = shot(j)
    return `<div class="panelhead"><b>${I('list')} 第 ${j.sel + 1} 镜 · 分镜编辑</b><small>${s.sec} 秒</small></div>
    <section class="stack"><label>镜头名称${field('title', s.title, 20)}</label>
    <label>画面提示词${area('prompt', s.prompt, 4)}</label>
    <div class="pair"><label>运镜${sel('motion', s.model === 'still' ? moves.slice(1) : moves, s.motion)}</label><label>时长（秒）${number('sec', s.sec, 2, 10)}</label></div>
    <label>光线风格${sel('style', styles, s.style)}</label><label>字幕${field('sub', s.sub, 36)}</label>
    <div class="row">${B('aiMove:-1', '前移', 'prev', 'outline', !j.sel)}${B('aiMove:1', '后移', 'next', 'outline', j.sel === j.shots.length - 1)}${B('aiDelete', '删除', '', 'subtle', j.shots.length <= 2)}</div></section>
    <section class="stack"><div class="line"><b>${I('lock', 14)} 全片定妆 V${j.looks.length}</b>${B('aiLook', '查看与修改', '', 'link', !j.shots.some(product))}</div>
    <div class="idBody">${thumb(j.looks.at(-1).refs[0])}<small>${E(j.looks.at(-1).text)}</small></div>
    <small>所有产品镜头共用。确认分镜后，可以分别选模型、首帧或其他角度图。</small></section>`
  }
  function stage(j) {
    const s = shot(j),
      v = s.versions.find((x) => x.id === s.preview),
      url = v && urls.get(v.uid),
      ok = v && v.spec === fingerprint(s),
      error = issueFor(j, s)
    return `<div class="cutTop line"><b>${pad(j.sel + 1)}　${E(s.title)}</b><small>${v ? '候选 V' + v.id + '　·　' + v.sec + ' 秒' + (ok ? '' : ' · 旧设置') : s.versions.length ? '当前设置 · 构图预览' : '构图预览 · 尚未生成视频'}</small></div>
 <div class="screen">${url ? `<video controls playsinline loop muted autoplay src="${url}"></video>` : v ? B('aiReplay', '重新载入候选', 'play', 'primary') : canvas(j.sel)} </div>
 <div class="takes"><div class="line"><b>本镜候选 · ${s.versions.length}</b><div class="row">${v && !ok ? B('aiLayout', '预览新设置', 'image', 'link') : ''}${B('aiCompare', '并排对比', 'layers', 'link', !v || s.versions.length < 2)}</div></div>
 <div class="row versions">${s.versions.map((x) => B('aiVersion:' + x.id, `V${x.id}　${modelName(x)} ${x.id === s.pick && valid(s) ? '✓' : ''}`, '', 'outline ' + active(x.id, s.preview))).join('') || '<small>右侧可换模型和参考图。生成后，对照定妆图核对首、中、尾帧。</small>'}</div>
 ${v ? `<small>${E(v.model ? refNames(j, v) : v.engine)} · ${v.style} · ${E(v.prompt)}</small>` : ''}
 ${v && product(v) && !ready(j, s, v) ? '<div class="warning">旧版定妆，仅供回看。请按当前定妆重新生成。</div>' : s.revise ? '<small class="warn">请调整提示词或参考图。若外形仍有偏差，可切换「原图运镜」。</small>' : ''}
 </div>
 <div class="footline">${v ? B('aiDownload', '下载本镜', 'export', 'outline', !url) : ''}<div class="push"></div>
 ${B('aiGenerate', s.versions.length ? '只重做这一镜' : '生成本镜视频', 'agent', v ? 'outline' : 'primary', !!error)}
 ${v && (!ok || s.pick !== v.id) && ready(j, s, v) ? B('aiPick', '核对并采用 V' + v.id, 'check', 'primary', !url) : ''}
 ${valid(s) ? B('aiNext', done(j) ? '进入合成' : '下一待做镜头', 'arrow', 'primary') : ''}</div>`
  }
  function mix(j) {
    const m = latest(j),
      url = m && urls.get(m.uid)
    return `<div class="line cutTop"><b>${m ? '成片 V' + m.id : '整片预览'}</b><small>${total(j.shots)} 秒 · ${j.ratio} · ${j.shots.length} 镜</small></div>
 <div class="screen">${url ? `<video controls playsinline src="${url}"></video>` : `<div class="mixEmpty">${canvas(0)}<b>${m ? '重载本地成片' : '所有镜头已就绪'}</b>${B('aiMix', m ? '重新载入成片' : '合成成片', 'video', 'primary')}</div>`}</div>
 <div class="takes"><div class="line"><b>成片时间线</b>${B('aiContinuity', '全片外观核对', 'layers', 'link')}</div><div class="reel">${j.shots.map((s, i) => `<button data-do="aiReturn:${i}" style="flex:${s.sec}">${canvas(i)}<small>${pad(i + 1)} · ${s.sec}s · V${s.pick}</small></button>`).join('')}</div></div>
 <div class="footline">${B('aiHistory', '成片记录', 'clock', 'outline')}<div class="push"></div>${url ? B('aiSave', '下载成片 MP4', 'export', 'primary') : B('aiMix', '合成成片', 'video', 'primary')}</div>`
  }
  function mixPanel(j) {
    const m = latest(j)
    return `<div class="panelhead"><b>${I('layers')} 合成设置</b><small>本地编码</small></div><section class="stack">
 ${flag('captions', '叠加逐镜字幕', j.captions)}${flag('fade', '镜头间淡出淡入', j.fade)}${flag('music', '添加轻电子配乐', j.music)}
 <div class="box">${j.ratio === '9:16' ? '360 × 640' : '640 × 360'} · 20 fps<br>MP4 · H.264 ${j.music ? '+ AAC' : ''}</div>
 <small>当前生成样片为低分辨率预演，含可选配乐，不生成配音。变更合成设置无需重做镜头。</small></section>
 <section class="stack"><b>逐镜字幕</b>${j.shots.map((s, i) => `<label>${time(startAt(j, i))} · ${E(s.title)}${field('caption' + i, s.sub, 36)}</label>`).join('')}
 ${B('aiSrt', '下载字幕 SRT', 'export', 'outline')}${m ? B('aiSheet', '下载分镜与来源', 'file', 'outline') : ''}</section>`
  }
  function validPreview(j, s) {
    return draft ? s : valid(s) || s
  }
  function paint(j) {
    app.querySelectorAll('[data-shot]').forEach((c) => {
      const i = +c.dataset.shot,
        s = draft
          ? {
              style: j.style,
              sec: 5,
              prompt: j.brief,
              motion: '环绕',
              engine: j.image ? '参考图动画' : '概念模型',
            }
          : j.shots[i]
      if (!s) return
      if (j.ratio === '9:16' && c.closest('.screen')) {
        c.width = 270
        c.height = 480
      }
      Cut.render(
        c.getContext('2d'),
        c.width,
        c.height,
        renderSpec(j, validPreview(j, s)),
        0.32,
        false,
      )
    })
  }
  function draw() {
    const j = current(),
      page = draft ? 0 : j.page
    if (!draft) initLook(j)
    const same = app.dataset.job === String(j.id) && app.dataset.view === String(page)
    const l = $('.side')?.scrollTop || 0,
      r = same ? $('.right')?.scrollTop || 0 : 0,
      top = same ? $('.scroll')?.scrollTop || 0 : 0
    app.dataset.job = j.id
    app.dataset.view = page
    save()
    app.innerHTML = `<header class="top"><span class="brand">${I('video', 22)} CCLink Studio</span><span class="project">${I('folder')} 眼镜研发</span><div class="push"></div><span class="demo">交互原型 · AI 离线模拟</span>${B('reset', '重新演示', 'reset', 'subtle')}</header>
 <div class="desk">${side(j)}<div class="tabs">${state.jobs.map((x) => B('work:' + x.id, `<span class="crop">${E(x.name)}</span>${I('pin', 12)}`, x.kind, 'tab ' + active(j.id, x.id))).join('')}${K('new', 'plus', '新建工作')}</div>
 <main class="director"><div class="progressNav">${steps.map((s, i) => B('aiPage:' + i, `<span>${i + 1}</span>${s}`, '', active(i, page), draft ? i !== 0 : (i === 2 && !j.confirmed) || (i === 3 && !done(j)))).join('')}</div>
 ${draft ? form(j) : page === 1 ? board(j) : page === 2 ? stage(j) : mix(j)}</main>
 <aside class="right director">${draft ? intro(j) : page === 3 ? mixPanel(j) : settings(j)}</aside></div>
 <footer class="bar"><span>${I('video', 14)} 视频创作　/　${draft ? '新建工作' : 'W' + pad(j.id) + '　' + E(j.name)}</span><div class="push"></div><span>${I('lock', 13)} 不上传素材 · 无付费调用</span><span>${memory ? '仅当前页面' : '当前标签会话'}</span></footer>`
    $('.side').scrollTop = l
    $('.right').scrollTop = r
    if ($('.scroll')) $('.scroll').scrollTop = top
    $('.tab.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    paint(j)
    if (!draft && j.page === 3 && $('.screen video'))
      $('.screen video').poster = $('.reel canvas').toDataURL()
    const sources = draft ? [j.image] : j.looks.flatMap((l) => l.refs.map((r) => r.img))
    if (sources.some(Boolean))
      Promise.all(sources.filter(Boolean).map(Cut.loadImage)).then(() => {
        if (current() === j) paint(j)
      })
  }

  function encodeDialog(title) {
    busy = new AbortController()
    dialog(
      title,
      '<p>只在当前浏览器编码，请保持页面打开。</p><progress style="width:100%" max="1" value="0"></progress>',
      B('aiAbort', '取消'),
    )
  }
  function clipFor(j, v) {
    return renderSpec(j, v)
  }
  function payload(j, m) {
    return {
      ratio: j.ratio,
      fade: m.fade,
      music: m.music,
      captions: m.captions,
      clips: m.items.map((item) => clipFor(j, item)),
    }
  }
  async function run(j, kind, item) {
    const s = shot(j),
      single = kind === 'take',
      isNew = !item
    if (single && !item) {
      const id = s.versions.length + 1
      item = {
        id,
        uid: [j.id, s.id, id].join('-'),
        spec: fingerprint(s),
        ...snapshot(s),
        inputs: {
          model: modelName(s),
          references: usedRefs(j, s).map((i) => lookAt(j, s).refs[i].name),
          prompt: compiled(j, s),
        },
        angle: (id - 1) % 2 ? 0.32 : -0.1,
      }
    } else if (!item) {
      const id = j.movies.length + 1
      item = {
        id,
        uid: 'movie' + j.id + '-' + id,
        key: movieKey(j),
        music: j.music,
        captions: j.captions,
        fade: j.fade,
        items: j.shots.map((x) => ({ ...valid(x), title: x.title, sub: x.sub })),
      }
    }
    const data = single
      ? { ratio: j.ratio, clips: [clipFor(j, item)], captions: false }
      : payload(j, item)
    encodeDialog(single ? '正在制作第 ' + (j.sel + 1) + ' 镜' : '正在合成 V' + item.id)
    const control = busy
    try {
      await Promise.all(data.clips.map((c) => Cut.loadImage(c.image)))
      const blob = await Cut.encode(
        data,
        (f) => {
          if ($('#modal progress')) $('#modal progress').value = f
        },
        control.signal,
      )
      if (control.signal.aborted) return
      urls.set(item.uid, URL.createObjectURL(blob))
      if (single) {
        if (isNew) {
          s.versions.push(item)
          s.revise = false
        }
        s.preview = item.id
      } else if (isNew) j.movies.push(item)
      modal.close()
      busy = null
      draw()
      if (!single && kind === 'history') history(j, item.id)
      else toast(single ? '候选已生成，确认采用后进入成片' : '合成完成，可播放和下载 MP4')
    } catch (e) {
      if (!control.signal.aborted)
        dialog(
          '本地编码失败',
          `<p>${E(e.message)}</p><p>保留已采用镜头和旧版成片。</p>`,
          B('close', '返回'),
        )
    } finally {
      if (control === busy) busy = null
    }
  }
  function history(j, id) {
    const m = j.movies.find((x) => x.id === id) || j.movies.at(-1),
      url = m && urls.get(m.uid)
    if (!m)
      return dialog(
        '成片记录',
        '<p>尚未合成成片。逐镜采用后，进入「合成成片」。</p>',
        B('close', '返回'),
      )
    dialog(
      '成片记录 · ' + E(j.name),
      `<div class="row">${j.movies.map((x) => B('aiHistory:' + x.id, 'V' + x.id, '', active(x.id, m.id))).join('')}</div>
 ${url ? `<video controls playsinline style="width:100%;max-height:44vh;background:#151d2d" src="${url}"></video>` : B('aiReload:' + m.id, '按已存参数重建本版', 'play', 'outline')}
 <p>${m.items.map((x, i) => '第 ' + (i + 1) + ' 镜 V' + x.id + ' · ' + x.sec + ' 秒').join('　/　')}</p><small>版本参数保存在本标签。刷新后可重新生成视频文件。</small>`,
      B('close', '返回') + B('aiSave:' + m.id, '下载本版 MP4', 'export', 'primary', !url),
      true,
    )
  }
  function saveFile(blob, name) {
    const a = document.createElement('a')
    a.href = typeof blob === 'string' ? blob : URL.createObjectURL(blob)
    a.download = name
    a.click()
    if (typeof blob !== 'string') setTimeout(() => URL.revokeObjectURL(a.href), 3000)
  }
  function revise(j) {
    dialog(
      '调整创作要求',
      `<label>主角 / 产品名<input id="aimain" value="${E(j.subject)}" maxlength="22"></label>
 <label>完整要求<textarea id="aibrief" rows="5" maxlength="500">${E(j.brief)}</textarea></label>
 <div class="pair"><label>镜头数<input id="ain" type="number" min="2" max="6" value="${j.shots.length}"></label><label>总时长（秒）<input id="ait" type="number" min="4" max="60" value="${total(j.shots)}"></label></div>
 <p class="note">将另建一份分镜提案，原工作的镜头和成片均保留。只改一镜可返回分镜表编辑。</p>`,
      B('close', '返回') + B('aiRebuild', '另建工作并重新拆镜', 'agent', 'primary'),
    )
  }
  function handle(a, arg) {
    const j = current(),
      n = +arg,
      s = j.shots?.[j.sel],
      v = s?.versions.find((x) => x.id === s.preview)
    if (a === 'aiLookSave') return changeLook(j)
    if (a === 'aiAbort' || busy) {
      busy?.abort()
      busy = null
      modal.close()
      return
    }
    if (!a.startsWith('ai')) {
      if (['mode', 'work', 'resetYes'].includes(a)) draft = null
      if (a === 'resetYes') {
        for (const u of urls.values()) URL.revokeObjectURL(u)
        urls.clear()
      }
      if (a === 'close') modal.querySelectorAll('video').forEach((el) => el.pause())
      return
    }
    if (!['aiRebuild', 'aiLookSave', 'aiApprove'].includes(a) && modal.open) modal.close()
    switch (a) {
      case 'aiHelp':
        return dialog(
          '从要求到成片',
          '<p>新建工作，输入创意或使用预设。确认分镜后，生成本镜视频，对照定妆图与首、中、尾帧，人工核对后采用。左侧「全片外观核对」可一次比较所有采用版。</p><p>全部采用后设置字幕、配乐和转场，合成并下载 MP4。重做任意一镜可保留旧成片。刷新后可按保存的参数重建视频。</p><p>推荐桌面版 Chrome。万相与即梦按已有产品方案模拟输入，双图模型为概念演示。仅用内置模型或所选角度图预演，不做多图融合和图像识别。</p>',
          B('close', '知道了'),
        )
      case 'aiSample':
        Object.assign(
          j,
          [
            blank(),
            {
              brief: '先用暖色光展示全貌，再推近镜架细节，然后横移展示镜腿，最后拉远定格。',
              style: styles[1],
              count: 4,
              length: 20,
              ratio: '16:9',
            },
            {
              brief: '用竖屏做一条预告。开场推近眼镜，镜头环绕主体，最后拉远展示品牌。',
              count: 3,
              length: 12,
              ratio: '9:16',
              style: styles[2],
            },
          ][n],
        )
        break
      case 'aiImport':
        return $('#aiUpload').click()
      case 'aiRemove':
        j.image = ''
        j.filename = ''
        break
      case 'aiCancel':
        draft = null
        return render()
      case 'aiCreate':
        return create()
      case 'aiRebuild': {
        const subject = $('#aimain').value.trim(),
          brief = $('#aibrief').value.trim(),
          count = +$('#ain').value,
          length = +$('#ait').value
        if (
          !subject ||
          !brief ||
          !Number.isInteger(count) ||
          !Number.isInteger(length) ||
          count < 2 ||
          count > 6 ||
          length < count * 2 ||
          length > count * 10
        ) {
          $('#modal .note').textContent = '请填写要求，选择 2–6 镜，每镜 2–10 秒。'
          return
        }
        modal.close()
        draft = {
          ...blank(),
          subject,
          brief,
          count,
          length,
          name: j.name.slice(0, 26) + ' · 新分镜',
          audience: j.audience,
          style: j.style,
          image: j.looks.at(-1).refs[0].img || '',
          filename: j.looks.at(-1).refs[0].name,
          looks: [copy(j.looks.at(-1))],
          ratio: j.ratio,
        }
        return create()
      }
      case 'aiPage':
        if (!n) {
          if (!draft) return revise(j)
          return
        }
        j.page = n
        break
      case 'aiRevise':
        return revise(j)
      case 'aiShot':
      case 'aiReturn':
        j.sel = n
        if (j.page === 3) j.page = 2
        break
      case 'aiMove': {
        const dst = j.sel + n
        j.shots[j.sel] = j.shots[dst]
        j.shots[dst] = s
        j.sel = dst
        j.confirmed = false
        break
      }
      case 'aiAdd':
        j.sel = j.shots.length
        j.shots.push(makeShot(j, j.sel, j.sel + 1, 4))
        j.confirmed = false
        break
      case 'aiDelete':
        return dialog(
          '移除这个镜头？',
          '<p>将移除当前镜头与候选，已合成的版本保留。</p>',
          B('close', '取消') + B('aiDeleteYes', '移除镜头', '', 'primary'),
        )
      case 'aiDeleteYes':
        j.shots.splice(j.sel, 1)
        j.sel = Math.min(j.sel, j.shots.length - 1)
        j.confirmed = false
        break
      case 'aiEdit':
        if (n === 0) s.style = '日落橙'
        else s.motion = n === 1 ? '环绕' : '推进'
        s.prompt = s.prompt
          .replace(/极夜蓝|日落橙|松石绿|紫罗兰/g, s.style)
          .replace(/，(环绕|横移|拉远|推进)，/g, '，' + s.motion + '，')
        if (n === 0 && !s.prompt.includes('暖光')) s.prompt += ' 暖光从侧面照入。'
        if (n === 1 || n === 2) s.prompt = s.prompt.replace(/环绕|横移|拉远|推进|推近/g, s.motion)
        if (n === 2 && !s.prompt.includes('聚焦边缘细节')) s.prompt += ' 聚焦边缘细节。'
        if (j.page === 1) j.confirmed = false
        break
      case 'aiConfirm': {
        const bad = j.shots.findIndex((x) => !x.title.trim() || !x.prompt.trim())
        if (bad !== -1) {
          j.sel = bad
          draw()
          return toast('请补齐镜头名称和提示词')
        }
        j.confirmed = true
        j.page = 2
        j.sel = Math.max(
          0,
          j.shots.findIndex((x) => !valid(x)),
        )
        break
      }
      case 'aiContinuity':
        return continuity(j)
      case 'aiLook':
        return lookDialog(j)
      case 'aiRefUpload':
        return $('#viewUpload').click()
      case 'aiUsePhoto':
        if (pendingImage) {
          const refs = lookAt(j, s).refs
          refs.push(pendingImage)
          s.ref = refs.length - 1
          pendingImage = null
        }
        break
      case 'aiSingle': {
        const [model, ref] = arg.split('-')
        s.ref = +ref
        s.model = 'wan'
        if (model === 'still') return modelChange(j, s, model)
        break
      }
      case 'aiRef':
        s.ref = n
        break
      case 'aiEmpty':
        s.productDraft = snapshot(s)
        Object.assign(s, {
          model: 'dream',
          ref: 0,
          look: 0,
          prompt: '柔和光束穿过暗色背景，尘埃缓缓飘过。',
          negative: '无产品、无人物、无文字。',
        })
        break
      case 'aiPreview':
        return inputDialog(j, s, false)
      case 'aiGenerate':
        return inputDialog(j, s, true)
      case 'aiRun':
        if (!issueFor(j, s)) return run(j, 'take')
        break
      case 'aiReplay':
        return run(j, 'take', v)
      case 'aiLayout':
        delete s.preview
        break
      case 'aiVersion':
        s.preview = n
        break
      case 'aiCompare': {
        const other =
          s.versions.find((x) => x.id === s.pick && x !== v) || s.versions.findLast((x) => x !== v)
        return dialog(
          '对比第 ' + (j.sel + 1) + ' 镜',
          `<div class="setup">${[other, v].map((x) => `<div class="stack"><b>V${x.id} · ${modelName(x)} · ${x.style} · ${x.motion}</b><small>${E(x.model ? refNames(j, x) : x.engine)}</small>${urls.has(x.uid) ? `<video style="width:100%;max-height:42vh" autoplay loop muted controls src="${urls.get(x.uid)}"></video>` : '<p>刷新后请先载入候选。</p>'}<p>${E(x.prompt)}</p>${B('aiVersion:' + x.id, '查看 V' + x.id, '', 'outline')}</div>`).join('')}</div>`,
          B('close', '返回'),
          true,
        )
      }
      case 'aiPick':
        if (ready(j, s, v)) return review(j, s, v)
        break
      case 'aiReject':
        s.revise = true
        draw()
        $('.right').scrollTop = 0
        return
      case 'aiApprove':
        if (!ready(j, s, v) || !modal.open || modal.querySelector('[data-review]:not(:checked)'))
          return
        modal.close()
        if (product(s) && !product(v)) s.productDraft = snapshot(s)
        Object.assign(s, snapshot(v))
        v.reviewed = true
        s.revise = false
        s.pick = v.id
        toast('已采用第 ' + (j.sel + 1) + ' 镜 V' + s.pick)
        break
      case 'aiNext':
        if (done(j)) j.page = 3
        else j.sel = j.shots.findIndex((x) => !valid(x))
        break
      case 'aiMix':
        if (done(j)) return run(j, 'mix', latest(j))
        break
      case 'aiReload':
        return run(
          j,
          'history',
          j.movies.find((m) => m.id === n),
        )
      case 'aiHistory':
        return history(j, n)
      case 'aiDownload':
        return saveFile(urls.get(v.uid), j.name + '-镜头' + (j.sel + 1) + '-V' + v.id + '.mp4')
      case 'aiSave': {
        const m = n ? j.movies.find((m) => m.id === n) : latest(j)
        return saveFile(urls.get(m.uid), j.name + '-V' + m.id + '.mp4')
      }
      case 'aiSheet':
        return saveFile(
          new Blob(
            [
              JSON.stringify(
                {
                  作品: j.name,
                  观众: j.audience,
                  要求: j.brief,
                  画幅: j.ratio,
                  定妆版本: j.looks.map((l, i) => ({
                    版本: i + 1,
                    描述: l.text,
                    主图: l.refs[0].name,
                  })),
                  版本: latest(j),
                },
                null,
                2,
              ),
            ],
            { type: 'application/json' },
          ),
          j.name + '-分镜.json',
        )
      case 'aiSrt': {
        const stamp = (t) => '00:' + time(t) + ',000'
        let z = 0
        return saveFile(
          new Blob([
            j.shots
              .map((x, i) =>
                x.sub
                  ? `${++z}\n${stamp(startAt(j, i))} --> ${stamp(startAt(j, i + 1))}\n${x.sub}\n`
                  : '',
              )
              .join('\n'),
          ]),
          j.name + '.srt',
        )
      }
    }
    draw()
    if (['aiShot', 'aiMove', 'aiAdd'].includes(a) && j.page === 1)
      $('.sceneRow.selected')?.scrollIntoView({ block: 'nearest' })
    if (['aiNext', 'aiShot', 'aiApprove', 'aiReturn'].includes(a)) $('.right').scrollTop = 0
  }
  document.addEventListener('change', async (e) => {
    const t = e.target,
      k = t.dataset.ai
    if (t.hasAttribute('data-review')) {
      const accept = $('[data-do="aiApprove"]')
      if (accept) accept.disabled = !!modal.querySelector('[data-review]:not(:checked)')
      return
    }
    if (['aiUpload', 'viewUpload', 'lookUpload'].includes(t.id) && t.files[0]) {
      const base = current(),
        id = t.id,
        saveLook = $('[data-do="aiLookSave"]')
      if (saveLook) saveLook.disabled = true
      try {
        const ref = await readRef(t.files[0])
        if (current() !== base || !t.isConnected) return
        t.value = ''
        if (id === 'aiUpload') {
          base.image = ref.img
          base.filename = ref.name
          draw()
        } else if (id === 'lookUpload') {
          pendingImage = ref
          $('#lookPhoto').innerHTML = thumb(ref)
          $('#lookError').textContent = '已选择 ' + ref.name + '，请同步检查外观描述。'
        } else {
          pendingImage = ref
          dialog(
            '确认是同一款产品',
            `<div class="pair">${[base.looks.at(-1).refs[0], ref].map((r, i) => `<div class="largeImage">${thumb(r)}<small>${i ? '本镜参考 · ' + E(r.name) : '全片定妆图'}</small></div>`).join('')}</div><p>${E(base.looks.at(-1).text)}</p><p>请比对型号、结构、颜色与标识。确认后加入本工作可用的角度图，仅本镜改用这张。</p>`,
            B('close', '取消') + B('aiUsePhoto', '确认同款并用于本镜', 'check', 'primary'),
            true,
          )
        }
      } catch {
        if (saveLook) $('#lookError').textContent = '图片读取失败，请重新选择。'
        else toast('请换用可读取的 PNG、JPEG 或 WebP 图片')
      } finally {
        if (saveLook) saveLook.disabled = false
      }
      return
    }
    if (!k) return
    const j = current(),
      v =
        t.type === 'number'
          ? Math.max(+t.min, Math.min(+t.max, Math.round(+t.value)))
          : t.type === 'checkbox'
            ? t.checked
            : t.value
    if (k.startsWith('caption') && k !== 'captions') j.shots[Number(k.slice(7))].sub = v
    else if (draft || j.page === 3) j[k] = v
    else {
      const s = shot(j)
      if (k === 'model') return modelChange(j, s, v)
      if (k === 'motion') s.prompt = s.prompt.replace(/环绕|横移|拉远|推进|推近/g, v)
      if (k === 'style')
        s.prompt = s.prompt.replace(/极夜蓝|日落橙|松石绿|紫罗兰|暖光|暖色|冷色|蓝光/g, v)
      s[k] = v
      if (k === 'prompt') {
        const last = (re) => [...v.matchAll(re)].at(-1)?.[0]
        const motion = last(/环绕|推近|推进|横移|拉远|特写/g)
        if (motion && !(motion === '环绕' && s.model === 'still'))
          s.motion = ['推近', '特写'].includes(motion) ? '推进' : motion
        const style = last(/极夜蓝|日落橙|松石绿|紫罗兰|暖光|暖色|冷色|蓝光/g)
        if (style)
          s.style = styles.includes(style) ? style : style.includes('暖') ? '日落橙' : '极夜蓝'
      }
      if (j.page === 1) j.confirmed = false
    }
    draw()
  })
  modal.addEventListener('close', () => {
    if (!modal.open) modal.querySelectorAll('video').forEach((el) => el.pause())
  })
  modal.addEventListener('cancel', () => {
    busy?.abort()
    busy = null
  })
  return { draw, setup, enabled, handle, status, isNew, openExample }
})()
