/**
 * CCLink Studio SVG 图标库
 *
 * 灵感来自 VSCode Codicons，统一 16x16 视口，stroke-based 风格。
 * 用法：<IconFiles size={20} />
 */

import React from 'react'

interface IconProps {
  size?: number
  className?: string
  style?: React.CSSProperties
}

const defaults: IconProps = { size: 16 }

function I({ size = 16, className, style }: IconProps, path: React.ReactNode): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={{ ...style, flexShrink: 0 }}
    >
      {path}
    </svg>
  )
}

/* ====== Activity Bar 图标 ====== */

export function IconNewConversation(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3 2.5h10a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H7l-4 3v-3a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1ZM6 7h4M8 5v4"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      strokeLinecap="round"
    />,
  )
}

export function IconArchive(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M2 2.5h12v3H2zM3.5 5.5v8h9v-8M6.5 8.5h3"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
      strokeLinecap="round"
    />,
  )
}

export function IconConversation(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3 2.5h10a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H7l-4 3v-3a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1ZM5.5 6h5M5.5 8.5h3"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      strokeLinecap="round"
    />,
  )
}

export function IconBots(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3.5 5.5h9a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1ZM8 5.5V3M6 8.5v1M10 8.5v1M1 8.5v2M15 8.5v2"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      strokeLinecap="round"
    />,
  )
}

export function IconNewBot(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M2.5 7h7a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1ZM6 7V5M4.5 9.7v1M7.5 9.7v1M12.8 1.8v4.4M10.6 4H15"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      strokeLinecap="round"
    />,
  )
}

export function IconHome(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M1.8 7 8 2l6.2 5M3.5 6v7.5h9V6"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconList(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M6 4h8M6 8h8M6 12h8M2 4h.3M2 8h.3M2 12h.3"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />,
  )
}

export function IconPencil(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="m3 10 7.8-7.8 2.1 2.1L5 12l-3 .7z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />,
  )
}

export function IconPaperclip(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="m6 10 5-5q2-2 3 0 .5 1-1 2.5l-6 6q-3 2-5-1-1-2 1-4l6-6"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />,
  )
}

/** 文件浏览器 */
export function IconFiles(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M4 1.5h5.5L13 5v8.5A1.5 1.5 0 0 1 11.5 15H4A1.5 1.5 0 0 1 2.5 13.5V3A1.5 1.5 0 0 1 4 1.5z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path d="M9.5 1.5V5H13" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <path
        d="M5 6.5h5.5M5 9h6M5 11.5h4.5"
        stroke="currentColor"
        strokeWidth="1.0"
        strokeLinecap="round"
        opacity="0.72"
      />
    </>,
  )
}

/** 项目 / 工作空间集合 */
export function IconProjects(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="2" y="2.5" width="5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.15" />
      <rect x="9" y="2.5" width="5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.15" />
      <rect x="2" y="9" width="5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.15" />
      <rect x="9" y="9" width="5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.15" />
    </>,
  )
}

/** 主机 */
export function IconHosts(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="2" y="2.5" width="12" height="4.75" rx="1" stroke="currentColor" strokeWidth="1.2" />
      <rect
        x="2"
        y="8.75"
        width="12"
        height="4.75"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M4.5 4.9h.01M4.5 11.1h.01M7 4.9h4.5M7 11.1h4.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 立体模型 / 硬件文件 */
export function IconCube(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M8 1.75 13.75 5v6L8 14.25 2.25 11V5z"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <path d="M2.5 5.1 8 8.25l5.5-3.15M8 8.25v5.8" stroke="currentColor" strokeWidth="1.15" />
    </>,
  )
}

/** 搜索 */
export function IconSearch(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="6.5" cy="6.5" r="4" stroke="currentColor" strokeWidth="1.2" />
      <path d="M9.5 9.5L14 14" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </>,
  )
}

/** 浏览器 / 地球 */
export function IconGlobe(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.2" />
      <ellipse cx="8" cy="8" rx="2.5" ry="6" stroke="currentColor" strokeWidth="1.0" />
      <path
        d="M2.5 8h11M3 5.5h10M3 10.5h10"
        stroke="currentColor"
        strokeWidth="0.8"
        opacity="0.6"
      />
    </>,
  )
}

/** 加密连接（HTTPS） */
export function IconLock(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.3" stroke="currentColor" strokeWidth="1.2" />
      <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" stroke="currentColor" strokeWidth="1.2" />
    </>,
  )
}

/** 数据源 / 数据库 */
export function IconDatabase(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <ellipse cx="8" cy="3.5" rx="5" ry="2" stroke="currentColor" strokeWidth="1.15" />
      <path d="M3 3.5v4c0 1.1 2.2 2 5 2s5-.9 5-2v-4" stroke="currentColor" strokeWidth="1.15" />
      <path d="M3 7.5v4c0 1.1 2.2 2 5 2s5-.9 5-2v-4" stroke="currentColor" strokeWidth="1.15" />
      <path d="M3 7.5c0 1.1 2.2 2 5 2s5-.9 5-2" stroke="currentColor" strokeWidth="1.15" />
    </>,
  )
}

/** 定时任务 / 时钟 */
export function IconClock(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M8 4.5v3.8l2.7 1.6"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 设置 / 齿轮 */
export function IconSettings(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.05 3.05l1.41 1.41M11.54 11.54l1.41 1.41M3.05 12.95l1.41-1.41M11.54 4.46l1.41-1.41"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </>,
  )
}

/** Studio 全局设置（三滑杆） */
export function IconStudioSettings(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M2 3.5H8.5M11.5 3.5H14M2 8H4.5M7.5 8H14M2 12.5H8.5M11.5 12.5H14"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <circle cx="10" cy="3.5" r="1.5" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="6" cy="8" r="1.5" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="10" cy="12.5" r="1.5" stroke="currentColor" strokeWidth="1.25" />
    </>,
  )
}

export function IconPanelLeft(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.4" stroke="currentColor" strokeWidth="1.2" />
      <path d="M6 3v10" stroke="currentColor" strokeWidth="1.2" />
    </>,
  )
}

/** 左栏框 + 左向小箭头：顶栏「项目导览」在子面板时表示「返回项目导览」。 */
export function IconPanelLeftBack(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.4" stroke="currentColor" strokeWidth="1.2" />
      <path d="M6 3v10" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M11 6 9 8l2 2"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

export function IconPanelRight(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.4" stroke="currentColor" strokeWidth="1.2" />
      <path d="M10 3v10" stroke="currentColor" strokeWidth="1.2" />
    </>,
  )
}

/** 用户 / 账户 */
export function IconUser(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="5.2" r="2.7" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M3.2 14c.5-2.8 2.3-4.2 4.8-4.2s4.3 1.4 4.8 4.2"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </>,
  )
}

/* ====== 文件/文件夹图标 ====== */

export function IconFolder(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3l1.5 1.5h6.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-8.5z"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    />,
  )
}

export function IconFile(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M4 1.5h5.5L13 5v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    />,
  )
}

export function IconQrCode(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M2 2h4.5v4.5H2zM9.5 2H14v4.5H9.5zM2 9.5h4.5V14H2zM9.5 9.5H11V11H9.5zM13 9.5h1v1M9.5 13v1h1M12.5 12.5H14V14h-1.5z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />,
  )
}

export function IconClipboard(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="4" y="3.5" width="9" height="11" rx="1.2" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M6.2 3.5v-1A1.2 1.2 0 0 1 7.4 1.3h2.2a1.2 1.2 0 0 1 1.2 1.2v1"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <path
        d="M6.5 7h4M6.5 9.5h4M6.5 12h2.5"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        opacity="0.72"
      />
      <path
        d="M3 5.5H2.5A1.2 1.2 0 0 0 1.3 6.7v5.8"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </>,
  )
}

export function IconChevronRight(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M6 3l5 5-5 5"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconChevronDown(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3 6l5 5 5-5"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/* ====== 浏览器导航 ====== */

export function IconBrowserBack(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M13 8H3.5M7.5 3.5L3 8l4.5 4.5"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconBrowserForward(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3 8h9.5M8.5 3.5L13 8l-4.5 4.5"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconArrowLeft(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M10 3L5 8l5 5"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconLevelUp(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3 9V3h6M3 3l10 10"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconLevelDown(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M13 7v6H7M13 13L3 3"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconArrowRight(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M6 3l5 5-5 5"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconRefresh(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M13.5 8A5.5 5.5 0 1 1 8 2.5M13.5 2.5v3h-3"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

export function IconTrash(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M2 4h12M6 4V2h4v2M3.5 4l.7 10h7.6l.7-10M6.5 7v4M9.5 7v4"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 橡皮擦（清理缓存） */
export function IconEraser(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M5.5 13.5 2.4 10.4a1 1 0 0 1 0-1.4L8.9 2.5a1 1 0 0 1 1.4 0l3.2 3.2a1 1 0 0 1 0 1.4l-6.4 6.4H5.5ZM5.6 5.8l4.6 4.6M7.1 13.5h6.4"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 月亮 / 网页夜览 */
export function IconMoon(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M14 9.2A6.2 6.2 0 0 1 6.8 2 6.2 6.2 0 1 0 14 9.2Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />,
  )
}

/** 桌面显示器 */
export function IconMonitor(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect
        x="1.5"
        y="2.5"
        width="13"
        height="9"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path d="M5.5 14h5M8 11.5V14" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </>,
  )
}

/** 手机 / 移动端 */
export function IconMobile(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="4" y="1.5" width="8" height="13" rx="1.6" stroke="currentColor" strokeWidth="1.2" />
      <path d="M7 12.5h2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </>,
  )
}

/** 放大（放大镜 +） */
export function IconZoomIn(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="6.5" cy="6.5" r="4" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M9.5 9.5L14 14M4.5 6.5h4M6.5 4.5v4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 缩小（放大镜 −） */
export function IconZoomOut(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="6.5" cy="6.5" r="4" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M9.5 9.5L14 14M4.5 6.5h4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 适应宽度（双向箭头） */
export function IconFitWidth(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path d="M2 8h12" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <path
        d="M4.5 5.5L2 8l2.5 2.5M11.5 5.5L14 8l-2.5 2.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2 3v10M14 3v10"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.5"
      />
    </>,
  )
}

/* ====== Agent / 状态 ====== */

/** 状态圆点 */
export function IconCircle({
  filled,
  color,
  ...p
}: IconProps & { filled?: boolean; color?: string }): React.ReactElement {
  const s = p.size ?? 16
  const r = filled ? 5 : 5
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 16 16"
      fill="none"
      className={p.className}
      style={p.style}
    >
      <circle
        cx="8"
        cy="8"
        r={r}
        fill={filled ? (color ?? 'currentColor') : 'none'}
        stroke={color ?? 'currentColor'}
        strokeWidth="1.2"
      />
    </svg>
  )
}

/** 发送 / 箭头上 */
export function IconSend(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M8 2v12M4 6l4-4 4 4"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 停止 */
export function IconStop(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <rect x="3" y="3" width="10" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.3" />,
  )
}

/** 麦克风（语音输入） */
export function IconMic(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect
        x="5.75"
        y="1.75"
        width="4.5"
        height="8"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.25M5.75 14.25h4.5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </>,
  )
}

/* ====== 通用 ====== */

export function IconExternalLink(p: IconProps = defaults): React.ReactElement {
  return I(p, <path d="M7 3H2v11h11V9M9 2h5v5M14 2 6 10" stroke="currentColor" />)
}

/** 链接 */
export function IconLink(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M6.5 9.5l3-3M9 11l1.5-1.5a3 3 0 0 0-4.24-4.24L5 6.5M7 5L5.5 6.5a3 3 0 0 0 4.24 4.24L11 8.5"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </>,
  )
}

/** Git 分支 */
export function IconBranch(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="4" cy="3" r="1.5" stroke="currentColor" strokeWidth="1.15" />
      <circle cx="4" cy="13" r="1.5" stroke="currentColor" strokeWidth="1.15" />
      <circle cx="12" cy="5" r="1.5" stroke="currentColor" strokeWidth="1.15" />
      <path
        d="M4 4.5v7M5.5 8h2A4.5 4.5 0 0 0 12 3.5"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 机器人 */
export function IconRobot(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="3" y="5" width="10" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
      <circle cx="6" cy="9" r="1" fill="currentColor" />
      <circle cx="10" cy="9" r="1" fill="currentColor" />
      <path
        d="M8 2v3M5 3l1.5 2M11 3l-1.5 2"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 费用/美元 */
export function IconHeart(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M8 13.5C8 13.5 2 9.7 2 5.8 2 4 3.3 2.7 5 2.7c1.3 0 2.4.8 3 1.9.6-1.1 1.7-1.9 3-1.9 1.7 0 3 1.3 3 3.1 0 3.9-6 7.7-6 7.7Z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />,
  )
}

/** 饮食 page: an apple outline. */
export function IconDiet(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M8 5.2C6.8 4.4 5.2 4.5 4.1 5.5 2.7 6.8 2.6 9.3 3.8 11.4c.8 1.5 1.9 2.6 3.1 2.6.5 0 .8-.2 1.1-.2s.6.2 1.1.2c1.2 0 2.3-1.1 3.1-2.6 1.2-2.1 1.1-4.6-.3-5.9-1.1-1-2.7-1.1-3.9-.3Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M8 5.1c0-1.4.8-2.5 2.1-2.9"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 心理 page: a half-filled circle (◐). */
export function IconMind(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.2" />
      <path d="M8 2.2a5.8 5.8 0 0 0 0 11.6Z" fill="currentColor" />
    </>,
  )
}

export function IconDollar(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path d="M8 1v14" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <path
        d="M11.5 4.5H6.75a2.25 2.25 0 0 0 0 4.5h2.5a2.25 2.25 0 0 1 0 4.5H4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 公司楼宇 */
export function IconBuilding(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3.5 14V2.5h9V14M2 14h12M6 5h1M9 5h1M6 7.5h1M9 7.5h1M7 14v-3h2v3"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 书签 */
export function IconBookmark(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3 2.5A1.5 1.5 0 0 1 4.5 1h7A1.5 1.5 0 0 1 13 2.5v12L8 11l-5 3.5v-12z"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    />,
  )
}

/** 下载：向下箭头 + 托盘 */
export function IconDownload(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M8 2v8M4.8 7L8 10.2 11.2 7M2.5 12.5v1h11v-1"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 图钉：固定显示 */
export function IconPin(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M9.5 2.5l4 4-2 1-2.5 2.5-.5 3-6-6 3-.5L8 4l1.5-1.5zM5.5 10.5L2.5 13.5"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 重新打开已关闭：逆时针箭头 + 时钟指针 */
export function IconReopen(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M3.2 6.2A5 5 0 1 1 3 9"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <path
        d="M3 3v3.3h3.3"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8 5.5V8l1.8 1.2"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 历史/时钟 */
export function IconHistory(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M8 4.5V8l2.5 1.5"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 画笔/外观 */
export function IconPaintbrush(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M12 2L6.5 7.5M12 2l2 2-5.5 5.5M12 2L10 4"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5.5 7.5C4 9 3 12 3 13c1 0 4-1 5.5-2.5"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 终端/命令行 */
export function IconTerminal(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect
        x="1.5"
        y="2.5"
        width="13"
        height="11"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.1"
      />
      <path
        d="M4 6l2.5 2L4 10M8 10h4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 键盘 */
export function IconKeyboard(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <rect x="1" y="4" width="14" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M4 7h1M7 7h1M10 7h1M4 10h8"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 关闭 (X) */
export function IconClose(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />,
  )
}

/** 网页发声 / 已静音；与底栏朗读共用线条风格，含义由提示文字区分。 */
export function IconPageAudio({ muted, ...p }: IconProps & { muted: boolean }): React.ReactElement {
  return I(
    { ...defaults, ...p },
    <>
      <path
        d="M2.4 6.2h2.3L8 3.4v9.2L4.7 9.8H2.4V6.2Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d={
          muted
            ? 'M10.2 6.2l3.6 3.6M13.8 6.2l-3.6 3.6'
            : 'M10.3 5.8a3.2 3.2 0 0 1 0 4.4M12.1 4.1a5.5 5.5 0 0 1 0 7.8'
        }
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </>,
  )
}

/** 加号 (+) */
export function IconPlus(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />,
  )
}

/** Sparkle / AI 魔法 */
export function IconSparkle(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M8 1l1.5 5.5L15 8l-5.5 1.5L8 15l-1.5-5.5L1 8l5.5-1.5L8 1z"
        stroke="currentColor"
        strokeWidth="1.0"
        strokeLinejoin="round"
        fill="none"
      />
    </>,
  )
}

/** 思考/脑 */
export function IconThinking(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M5.5 11.5c0 1 1 2.5 2.5 2.5s2.5-1.5 2.5-2.5"
        stroke="currentColor"
        strokeWidth="1.0"
        strokeLinecap="round"
      />
      <circle cx="6.5" cy="6.5" r="0.5" fill="currentColor" />
      <circle cx="9.5" cy="6.5" r="0.5" fill="currentColor" />
    </>,
  )
}

/** 工具/扳手 */
export function IconTool(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M13.5 4.5l-2 2-2-2 2-2a3.5 3.5 0 0 0-4 4.5L3 9.5a1.5 1.5 0 0 0 2 2L9.5 7a3.5 3.5 0 0 0 4-2.5z"
        stroke="currentColor"
        strokeWidth="1.0"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 成功/勾 */
export function IconCheck(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M3.5 8.5l3 3 6-7"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 错误 */
export function IconError(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.1" />
      <path d="M8 5v3.5M8 10.5v.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </>,
  )
}

/** 云（云存储） */
export function IconCloud(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M4.5 11.5a3 3 0 0 1-.27-5.98A4.5 4.5 0 0 1 12 6.5a2.5 2.5 0 0 1 .5 4.95V11.5H4.5z"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />,
  )
}

export function IconCloudDownload(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M4.2 11.5a3 3 0 0 1-.5-5.96A4.4 4.4 0 0 1 12.4 6a2.8 2.8 0 0 1-.4 5.55M8 7.5v7M5.5 12 8 14.5 10.5 12"
      stroke="currentColor"
      strokeWidth="1.15"
      strokeLinecap="round"
      strokeLinejoin="round"
    />,
  )
}

/** 同步（循环箭头） */
export function IconSync(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M2.5 8A5.5 5.5 0 0 1 12 4"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M13.5 8A5.5 5.5 0 0 1 4 12"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M12 1.5V4h2.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 14.5V12H1.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 云 + 勾（已同步） */
export function IconCloudCheck(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M4.5 11.5a3 3 0 0 1-.27-5.98A4.5 4.5 0 0 1 12 6.5a2.5 2.5 0 0 1 .5 4.95V11.5H4.5z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M6 9l1.5 1.5L10 7.5"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>,
  )
}

/** 皇冠（Pro 标识） */
export function IconCrown(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <path
      d="M2 11L3.5 4.5L6 7L8 3L10 7L12.5 4.5L14 11H2z"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
      strokeLinecap="round"
    />,
  )
}

/** 报纸（科技日报） */
export function IconNewspaper(p: IconProps = defaults): React.ReactElement {
  return I(
    p,
    <>
      <path
        d="M2.5 3.5h9v9a1.5 1.5 0 0 0 1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5v-9Z"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d="M11.5 6h2v6.5a1.5 1.5 0 0 1-1.5 1.5"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d="M4.5 6h5M4.5 8.5h5M4.5 11h3"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </>,
  )
}

export function IconVoiceWave({ muted, ...p }: IconProps & { muted?: boolean }) {
  return I(
    p,
    <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M2.5 8h.01M5 5.5v5M8 3v10M11 5.5v5M13.5 8h.01" />
      {muted && <path d="M2 2l12 12" />}
    </g>,
  )
}
export function IconVoiceGrip(p: IconProps) {
  return I(
    p,
    <g fill="currentColor">
      {[4, 8, 12].map((y) => (
        <g key={y}>
          <circle cx="5.5" cy={y} r="1" />
          <circle cx="10.5" cy={y} r="1" />
        </g>
      ))}
    </g>,
  )
}
export function IconVoiceSpeaker({ muted, ...p }: IconProps & { muted: boolean }) {
  return I(
    p,
    <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 6h3l4-3v10l-4-3H2Z" />
      <path d={muted ? 'M11 6l3 4M14 6l-3 4' : 'M11.5 5.8a3.2 3.2 0 0 1 0 4.4'} />
    </g>,
  )
}
