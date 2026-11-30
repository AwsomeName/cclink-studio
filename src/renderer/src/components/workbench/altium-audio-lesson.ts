// Sheet coordinates in the audited SchDoc (positive Y points up). Each polyline
// is a continuous conductor. Never draw across a component or a same-name jump.
export type SheetBox = readonly [left: number, bottom: number, right: number, top: number]
export type AudioChannel = 'left' | 'right'

export interface AudioStop {
  title: string
  explanation: string
  focus: SheetBox
  wires?: string[]
  marks: SheetBox[]
  next?: string
  jump?: SheetBox
}

// Paper origin and viewBox of the pinned altiumts rendering, with hidden text on or off.
export const audioSheet = { width: 3370.5, height: 2450.5, originX: 110.25, originY: 2340.25 }
export const u9Symbol: SheetBox = [285, 797, 375, 878]

function audioStops(channel: AudioChannel): AudioStop[] {
  const left = channel === 'left'
  const side = left ? '左' : '右'
  const out = left ? 'AOUTL（7 脚）' : 'AOUTR（10 脚）'
  const firstCap = left ? 'C83' : 'C82'
  const resistor = left ? 'R49' : 'R47'
  const label = left ? 'AUDIO_L_O' : 'AUDIO_R_O'
  const inputCap = left ? 'C35' : 'C22'
  const input = left ? 'INL+（20 脚）' : 'INR+（16 脚）'
  const pins = left ? '3、4' : '1、2'
  const outY = left ? 820 : 850
  const labelY = left ? 820 : 925
  const inputY = left ? 734 : 824
  const jackY = left ? 807 : 787
  const labelBox: SheetBox = [left ? 728 : 733, labelY - 2, 793, labelY + 13]

  return [
    {
      title: 'U9 把数字声音变成左右声道的模拟信号',
      explanation:
        'U9 是图上的编号，CS4344 是型号。数字声音从左侧 SDIN（1 脚）进来，从右侧 AOUTL（7 脚）和 AOUTR（10 脚）分两路送出。',
      focus: [162, 773, 432, 904],
      marks: [
        [277, 846, 323, 855],
        [329, 816, 384, 825],
        [329, 846, 384, 855],
      ],
      next: '声音接下来去了哪里？',
    },
    {
      title: side + '声道先到电容 ' + firstCap,
      explanation:
        '从 U9 右侧的 ' +
        out +
        ' 沿高亮线走。碰到的第一颗器件是 ' +
        firstCap +
        '，它让变化的音频信号通过，隔开两侧的直流电位。',
      focus: [268, outY - 52, 552, Math.max(880, outY + 35)],
      wires: [`380,${outY} 465,${outY}`],
      marks: [[472, outY - 7, 488, outY + 7]],
      next: '越过电容，看下一段',
    },
    {
      title: '经过 ' + resistor + '，找到 ' + label,
      explanation:
        '从 ' +
        firstCap +
        ' 的另一端，沿去往功放的方向过电阻 ' +
        resistor +
        '。右端文字是这根线的名字。点图上的同名标签，就能接着读另一处。',
      focus: [454, Math.min(outY, labelY) - 45, 800, labelY + 34],
      wires: left
        ? ['495,820 605,820', '655,820 785,820']
        : ['495,850 525,850 525,925 610,925', '660,925 785,925'],
      marks: [[left ? 614 : 619, labelY - 5, left ? 646 : 651, labelY + 5]],
      jump: labelBox,
      next: '跳到 U5 旁的同名标签',
    },
    {
      title: label + ' 经 ' + inputCap + ' 进入 U5',
      explanation:
        '仍在同一张图。两个 ' +
        label +
        ' 标签表示同一网络。从这里沿线经过电容 ' +
        inputCap +
        '，到 U5 的 ' +
        input +
        '。这颗功放利用供电来驱动扬声器。',
      focus: [1165, inputY - 26, 1440, Math.max(875, inputY + 35)],
      wires: left
        ? ['1183.84252,734 1233.84252,734', '1253.84252,734 1290,734']
        : ['1179.84252,824 1229.84252,824', '1249.84252,824 1290,824'],
      marks: [[1286, inputY - 5, 1338, inputY + 5]],
      next: '看 U5 的一对输出',
    },
    {
      title: 'U5 用两根线驱动' + side + '声道',
      explanation: left
        ? 'OUTL+（2 脚）与 OUTL−（5 脚）是一对。顺着 +OUT_L_0 和 -OUT_L0 两个网络，去看板上的接口。'
        : 'OUTR+（14 脚）与 OUTR−（11 脚）是一对。顺着 +OUT_R_0 和 -OUT_R0 两个网络，去看板上的接口。',
      focus: [1302, inputY - 54, 1514, Math.max(875, inputY + 35)],
      wires: [`1430,${inputY} 1499,${inputY}`, `1430,${inputY - 20} 1499,${inputY - 20}`],
      marks: [
        [1372, inputY - 4, 1431, inputY + 5],
        [1372, inputY - 24, 1431, inputY - 15],
      ],
      next: '跟到板上接口 J9',
    },
    {
      title: '到达 J9 的 ' + pins + ' 脚',
      explanation:
        side +
        '声道的正、负输出分别接到 J9 的 ' +
        pins +
        ' 脚。原图隐藏了 J9 的位号，当前标出的是它的连接器符号。要继续找到实际扬声器，下一份资料是 J9 的线束接线图。',
      focus: [908, 751, 1081, 854],
      wires: [`971,${jackY} 1012,${jackY}`, `971,${jackY + 10} 1012,${jackY + 10}`],
      marks: [[941, jackY - 4, 971, jackY + 14]],
    },
  ]
}

export const audioLessons = { left: audioStops('left'), right: audioStops('right') }
