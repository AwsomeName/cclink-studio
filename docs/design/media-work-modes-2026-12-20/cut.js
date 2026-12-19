// 原型内的本地播放器与导出器。RGB 画布经 WebCodecs 编码，按展示顺序写入 MP4。
const Cut = (() => {
  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    return out
  }
  const u16 = (n) => [(n >> 8) & 255, n & 255],
    u32 = (n) => [...u16(n >>> 16), ...u16(n)]
  const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0)),
    zero = (n) => new Uint8Array(n)
  function box(name, ...args) {
    const len = args.reduce((n, p) => n + p.length, 8)
    return concat(u32(len), ascii(name), ...args)
  }
  const full = (name, flags, ...p) => box(name, u32(flags), ...p)
  const mat = [
    ...u32(65536),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...u32(65536),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...u32(0x40000000),
  ]
  const fps = 20,
    sr = 48000
  function packageMovie(video, sound, w, h, len) {
    const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isomiso2avc1mp41'))
    const mvhd = full(
      'mvhd',
      0,
      zero(8),
      u32(1000),
      u32(len * 1000),
      u32(65536),
      u16(256),
      zero(10),
      mat,
      zero(24),
      u32(3),
    )
    let offset = ftyp.length + 8
    const track = (t, a = false) => {
      const entry = a
        ? box(
            'mp4a',
            zero(6),
            u16(1),
            zero(8),
            u16(1),
            u16(16),
            zero(4),
            u32(sr * 65536),
            full(
              'esds',
              0,
              [3, 25, 0, 2, 0, 4, 17, 64, 21, 0, 0, 0],
              u32(96000),
              u32(96000),
              [5, 2, 0x11, 0x88, 6, 1, 2],
            ),
          )
        : box(
            'avc1',
            zero(6),
            u16(1),
            zero(16),
            u16(w),
            u16(h),
            u32(0x480000),
            u32(0x480000),
            zero(4),
            u16(1),
            zero(32),
            u16(24),
            u16(65535),
            box('avcC', t.config),
          )
      const count = t.samples.length,
        scale = a ? sr : fps,
        delta = a ? 1024 : 1
      const tables = [
        full('stsd', 0, u32(1), entry),
        full('stts', 0, u32(1), u32(count), u32(delta)),
        full('stsc', 0, u32(1), u32(1), u32(count), u32(1)),
        full('stsz', 0, zero(4), u32(count), ...t.samples.map((p) => u32(p.length))),
        full('stco', 0, u32(1), u32(offset)),
      ]
      if (!a) tables.push(full('stss', 0, u32(t.keys.length), ...t.keys.map(u32)))
      offset += t.samples.reduce((n, p) => n + p.length, 0)
      const minf = box(
        'minf',
        a ? full('smhd', 0, zero(4)) : full('vmhd', 1, zero(8)),
        box('dinf', full('dref', 0, u32(1), full('url ', 1))),
        box('stbl', ...tables),
      )
      const mdia = box(
        'mdia',
        full('mdhd', 0, zero(8), u32(scale), u32(count * delta), u16(0x55c4), zero(2)),
        full(
          'hdlr',
          0,
          zero(4),
          ascii(a ? 'soun' : 'vide'),
          zero(12),
          ascii(a ? 'Audio' : 'Video'),
          [0],
        ),
        minf,
      )
      return box(
        'trak',
        full(
          'tkhd',
          7,
          zero(8),
          u32(a ? 2 : 1),
          zero(4),
          u32(len * 1000),
          zero(12),
          u16(a ? 256 : 0),
          zero(2),
          mat,
          u32(a ? 0 : w * 65536),
          u32(a ? 0 : h * 65536),
        ),
        ...(a
          ? [box('edts', full('elst', 0, u32(1), u32(len * 1000), u32(0), u16(1), u16(0)))]
          : []),
        mdia,
      )
    }
    const moov = box('moov', mvhd, track(video), ...(sound ? [track(sound, true)] : []))
    return new Blob(
      [
        ftyp,
        concat(u32(offset - ftyp.length), ascii('mdat')),
        ...video.samples,
        ...(sound?.samples || []),
        moov,
      ],
      { type: 'video/mp4' },
    )
  }
  function tune(t, len) {
    const pulse = t * 2,
      beat = Math.floor(pulse),
      decay = pulse - beat
    const root = [146.83, 110, 130.81, 98][Math.floor(beat / 4) % 4]
    const wave = (n) => Math.sin((2 * Math.PI * n * decay) / 2)
    return (
      Math.min(1, t * 4, (len - t) * 2) *
      Math.min(1, decay * 50, (1 - decay) * 10) *
      (0.09 * wave(root) +
        0.05 * wave(1.5 * root) +
        0.14 * Math.exp(-4 * decay) * wave(root * [2, 3, 4, 3, 2, 3, 5, 4][beat % 8]))
    )
  }
  async function encode(movie, progress, signal) {
    if (!window.VideoEncoder) throw Error('当前浏览器不支持本地编码，请使用桌面版 Chrome。')
    const canvas = document.createElement('canvas'),
      portrait = movie.ratio === '9:16'
    const w = (canvas.width = portrait ? 360 : 640),
      h = (canvas.height = portrait ? 640 : 360)
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true }),
      len = movie.clips.reduce((n, c) => n + c.sec, 0)
    const video = { samples: [], keys: [] },
      sound = movie.music ? { samples: [], keys: [] } : null
    let error, ve, ae
    const output = (t) => (chunk, meta) => {
      if (meta?.decoderConfig?.description)
        t.config = new Uint8Array(meta.decoderConfig.description)
      const bytes = new Uint8Array(chunk.byteLength)
      chunk.copyTo(bytes)
      t.samples.push(bytes)
      if (chunk.type === 'key') t.keys.push(t.samples.length)
    }
    const fail = (e) => {
      error = e
    }
    const guard = () => {
      if (signal.aborted) throw Error('已取消')
      if (error) throw error
    }
    try {
      ve = new VideoEncoder({ output: output(video), error: fail })
      ve.configure({
        codec: 'avc1.42001f',
        width: w,
        height: h,
        bitrate: 1400000,
        framerate: fps,
        latencyMode: 'realtime',
        avc: { format: 'avc' },
      })
      let frame = 0
      for (let i = 0; i < movie.clips.length; i++) {
        const c = movie.clips[i]
        for (let k = 0; k < c.sec * fps; k++, frame++) {
          guard()
          render(ctx, w, h, c, k / (c.sec * fps), movie.captions, movie.fade, i)
          const vf = new VideoFrame(canvas, { timestamp: frame * 50000, duration: 50000 })
          try {
            ve.encode(vf, { keyFrame: k % 40 === 0 })
          } finally {
            vf.close()
          }
          if (frame % 15 === 0) {
            progress(frame / (len * fps))
            await new Promise((r) => setTimeout(r, 2))
          }
          while (ve.encodeQueueSize > 12) {
            guard()
            await new Promise((r) => setTimeout(r, 4))
          }
        }
      }
      await ve.flush()
      guard()
      if (!video.config || video.samples.length !== len * fps)
        throw Error('视频编码未完整返回，保留当前剪辑，请重试。')
      if (sound) {
        if (!window.AudioEncoder) throw Error('当前浏览器没有 AAC 编码器，请关闭配乐再合成。')
        ae = new AudioEncoder({ output: output(sound), error: fail })
        ae.configure({ codec: 'mp4a.40.2', sampleRate: sr, numberOfChannels: 1, bitrate: 96000 })
        for (let p = 0; p < len * sr; p += 4096) {
          guard()
          const data = new Float32Array(Math.min(4096, len * sr - p))
          for (let n = 0; n < data.length; n++) data[n] = tune((p + n) / sr, len)
          const af = new AudioData({
            format: 'f32',
            sampleRate: sr,
            numberOfFrames: data.length,
            numberOfChannels: 1,
            timestamp: Math.round((p * 1e6) / sr),
            data,
          })
          ae.encode(af)
          af.close()
          if (p % 131072 === 0) await new Promise((r) => setTimeout(r, 1))
        }
        await ae.flush()
        guard()
        if (!sound.samples.length) throw Error('未能写入配乐，请关闭配乐重试')
      }
      return packageMovie(video, sound, w, h, len)
    } finally {
      for (const enc of [ve, ae]) if (enc && enc.state !== 'closed') enc.close()
    }
  }
  const palettes = {
    极夜蓝: ['#071022', '#27497a', '#75cfff', '#b9eaff', '#152033'],
    日落橙: ['#281321', '#984337', '#ffbf87', '#ffdfb5', '#3b2328'],
    松石绿: ['#041921', '#075653', '#5ff5ce', '#bcffeb', '#112d32'],
    紫罗兰: ['#130e2a', '#472a7f', '#dba0ff', '#ede1ff', '#211432'],
  }
  const images = new Map()
  async function loadImage(url) {
    if (!url || images.has(url)) return
    const img = new Image()
    img.src = url
    await img.decode()
    images.set(url, img)
  }
  function render(ctx, w, h, c, t, captions = true, fade = false, index = 0) {
    const p = palettes[c.style] || palettes['极夜蓝'],
      f = Math.min(w, h),
      vert = w < h
    if (c.model && /定格|停稳/.test(c.prompt)) t = Math.min(1, t / 0.8)
    const seed = Array.from(c.prompt || '').reduce((a, x) => (a * 17 + x.charCodeAt(0)) % 997, 23)
    const ease = t * t * (3 - 2 * t),
      motion = c.motion
    const rawAngle =
      motion === '环绕'
        ? -0.76 + ease * 1.55
        : motion === '横移'
          ? 0.35 - 0.55 * ease
          : motion === '拉远'
            ? -0.18 - 0.36 * ease
            : -0.42 + 0.29 * ease
    const travel =
      motion === '环绕'
        ? /定格|停稳/.test(c.prompt)
          ? 0.82
          : 1.25
        : motion === '横移'
          ? -0.56
          : motion === '拉远'
            ? -0.36
            : 0.29
    const a = c.fixed
      ? 0
      : c.model
        ? ease *
          travel *
          (c.view > 0 ? -1 : 1) *
          (c.model === 'pair' ? 0.74 : 1) *
          (1 + (c.angle || 0) * 0.22)
        : rawAngle
    const zoom =
      (c.scale || 1) *
      (c.model
        ? motion === '推进'
          ? 1 + ease * 0.42
          : motion === '拉远'
            ? 1 - 0.25 * ease
            : 1
        : motion === '推进'
          ? 1.12 + ease * 0.44
          : motion === '拉远'
            ? 1.24 - 0.47 * ease
            : 1)
    ctx.save()
    const g = ctx.createRadialGradient(
      w * (0.45 + 0.12 * Math.sin(t * 3 + seed)),
      h * 0.48,
      0,
      w / 2,
      h / 2,
      Math.max(w, h) * 0.66,
    )
    g.addColorStop(0, p[2])
    g.addColorStop(0.4, p[1])
    g.addColorStop(1, p[0])
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)
    const floor = ctx.createLinearGradient(0, h * 0.48, 0, h)
    floor.addColorStop(0, p[0] + '00')
    floor.addColorStop(0.64, p[0] + 'cc')
    floor.addColorStop(1, p[0])
    ctx.fillStyle = floor
    ctx.fillRect(0, h * 0.48, w, h * 0.52)
    for (let n = 0; n < 58; n++) {
      ctx.fillStyle = p[3] + '58'
      ctx.beginPath()
      ctx.arc(
        w * ((n * 0.618 + seed + t * 0.024) % 1),
        h * (0.08 + 0.68 * ((n * 0.311 + seed * 0.02) % 1) - 0.05 * t),
        0.5 + (n % 3) * 0.22,
        0,
        7,
      )
      ctx.fill()
    }
    if (c.empty) {
      ctx.save()
      ctx.translate(w * (0.12 + ease * 0.7), h * 0.5)
      ctx.rotate(0.48)
      for (let i = -2; i <= 2; i++) {
        const x = i * f * 0.17,
          r = f * (0.07 + 0.05 * Math.cos(t * 5 + i)),
          beam = ctx.createLinearGradient(x - r, 0, x + r, 0)
        beam.addColorStop(0, p[2] + '00')
        beam.addColorStop(0.5, p[3] + '65')
        beam.addColorStop(1, p[2] + '00')
        ctx.fillStyle = beam
        ctx.fillRect(x - r, -h, 2 * r, h * 2)
      }
      ctx.restore()
    } else {
      ctx.translate(
        w / 2 + (motion === '横移' ? (c.model ? ease : ease - 0.5) * w * 0.16 : 0),
        h * 0.48,
      )
      ctx.scale((f / 360) * (vert ? 0.68 : 1) * zoom, (f / 360) * (vert ? 0.68 : 1) * zoom)
      const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 180)
      shadow.addColorStop(0, '#0009')
      shadow.addColorStop(1, '#0000')
      ctx.save()
      ctx.translate(0, 93)
      ctx.scale(1, 0.14)
      ctx.fillStyle = shadow
      ctx.fillRect(-180, -180, 360, 360)
      ctx.restore()
      const image = images.get(c.image)
      if (image) {
        const k = Math.min(435 / image.width, 248 / image.height)
        ctx.transform(Math.cos(a * 0.8), 0.055 * Math.sin(a), 0, 1, 0, 0)
        ctx.drawImage(
          image,
          (-image.width * k) / 2,
          (-image.height * k) / 2,
          image.width * k,
          image.height * k,
        )
      } else {
        const ang = c.view != null ? c.view + a : a + (c.angle || 0) + 0.1 * ((seed % 4) - 2),
          tilt =
            c.view != null
              ? 0.22 + (c.fixed ? 0 : 0.06 * ease * Math.cos(t * 3 + seed))
              : 0.22 + 0.075 * Math.cos(t * 3 + seed),
          cos = Math.cos,
          sin = Math.sin
        const project = ([x, y, z]) => {
          const X = x * cos(ang) - z * sin(ang),
            Z = x * sin(ang) + z * cos(ang),
            Y = y * cos(tilt) + Z * sin(tilt),
            depth = Z * cos(tilt) - y * sin(tilt),
            k = 660 / (720 + depth)
          return [X * k, Y * k, depth, k]
        }
        const parts = []
        function shape(pts, stroke, lw, fill = null) {
          const ps = pts.map(project)
          parts.push([
            ps.reduce((n, s) => n + s[2], 0) / ps.length,
            () => {
              ctx.beginPath()
              for (const [x, y] of ps) ctx.lineTo(x, y)
              if (fill) {
                ctx.closePath()
                ctx.fillStyle = fill
                ctx.fill()
              }
              if (stroke) {
                ctx.strokeStyle = stroke
                ctx.lineWidth = lw * ps[0][3]
                ctx.stroke()
              }
            },
          ])
        }
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        const lens = ctx.createLinearGradient(-58, -54, 20, 54)
        lens.addColorStop(0, '#091329')
        lens.addColorStop(0.38, p[4])
        lens.addColorStop(0.56, p[1])
        lens.addColorStop(0.58, p[2])
        lens.addColorStop(0.59, p[1])
        lens.addColorStop(1, '#071122ee')
        const ring = (x, y, z, rx, ry, exponent = 1) =>
          Array.from({ length: 65 }, (_, i) => {
            const u = (i * Math.PI) / 32,
              sp = (q) => Math.sign(q) * Math.abs(q) ** exponent
            return [x + rx * sp(cos(u)), y + ry * sp(sin(u)), z]
          })
        for (const d of [-1, 1]) {
          const edge = 146 * d
          const arm = [
            [edge, -27, -60],
            [d * 153, -24, 4],
            [d * 145, -18, 95],
            [d * 123, 2, 144],
          ]
          shape(arm, '#070d16', 15)
          shape(
            arm.map(([x, y, z]) => [x, y - 6, z]),
            p[2],
            1.7,
          )
          shape(
            [
              [edge, -27, -60],
              [d * 153, -24, 6],
            ],
            p[4],
            25,
          )
          shape(
            [
              [edge, -36, -60],
              [d * 153, -33, 6],
            ],
            p[3],
            1.8,
          )
          shape(ring(80 * d, 0, -60, 67, 49, 0.65), p[4], 13, lens)
          shape(ring(80 * d, 0, -64, 68, 50, 0.65), p[3], 1.7)
          shape(ring(80 * d, 0, -66, 63, 45, 0.65), '#080d18', 3)
          shape(
            [
              [edge, -31, -66],
              [d * 126, -32, -66],
            ],
            '#060e18',
            17,
          )
          shape(ring(d * 140, -31, -69, 5, 5), p[2], 1.6, '#0b0f15')
          shape(ring(d * 140, -31, -71, 2, 2), null, 0, p[3])
        }
        shape(
          [
            [-17, -19, -63],
            [-7, -23, -63],
            [7, -23, -63],
            [17, -19, -63],
          ],
          '#0b1222',
          9,
        )
        shape(
          [
            [-17, -23, -64],
            [-7, -27, -64],
            [7, -27, -64],
            [17, -23, -64],
          ],
          p[3],
          1.4,
        )
        parts.sort((a, b) => b[0] - a[0]).forEach((x) => x[1]())
      }
    }
    ctx.restore()
    ctx.save()
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    if (captions && c.sub) {
      let size = Math.round(f * 0.058)
      ctx.font = '600 ' + size + 'px sans-serif'
      const lines = []
      let line = ''
      for (const ch of c.sub) {
        if (ctx.measureText(line + ch).width > w * 0.84) {
          lines.push(line)
          line = ''
        }
        line += ch
      }
      lines.push(line)
      lines
        .slice(0, 3)
        .forEach((l, k, ls) => ctx.fillText(l, w / 2, h * 0.87 - (ls.length - 1 - k) * size * 1.35))
    }
    if (fade) {
      ctx.fillStyle = 'rgba(0,0,0,' + Math.max(0, 1 - Math.min(t, 1 - t) * c.sec * 4) + ')'
      ctx.fillRect(0, 0, w, h)
    }
    ctx.restore()
  }
  return { encode, render, palettes, loadImage }
})()
