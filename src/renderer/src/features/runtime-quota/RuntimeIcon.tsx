/**
 * Monochrome runtime glyphs for the quota status bar and popover (16×16 viewBox, currentColor).
 * Drawn for Studio rather than copied from vendor logos: a GPL repository should not ship
 * third-party marks, and at 13px the vendor marks are too alike to tell apart.
 */
export function RuntimeIcon(props: {
  runtimeId: string
  name: string
  size?: number
  className?: string
}): React.ReactElement {
  const size = props.size ?? 13
  const common = {
    className: `rq-runtime-icon${props.className ? ` ${props.className}` : ''}`,
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    'aria-hidden': true as const,
  }
  switch (props.runtimeId) {
    case 'codex':
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeLinejoin="round">
          <path d="M8 1.6L13.5 4.8V11.2L8 14.4L2.5 11.2V4.8Z" strokeWidth="1.45" />
          <path d="M6.4 5.6L9.9 8L6.4 10.4" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )
    case 'antigravity':
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeLinecap="round">
          <path d="M3.1 12.1L8 2.4L12.9 12.1" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M5.4 13.4Q8 11.7 10.6 13.4" strokeWidth="1.35" />
          <circle cx="8" cy="8.7" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'claude-local':
    case 'claude-code':
      return (
        <svg {...common} fill="currentColor">
          <path d="M7.2 2.1C7.55 6.0 8.5 7.95 12.3 8.5C8.5 9.05 7.55 11.0 7.2 14.8C6.85 11.0 5.9 9.05 2.1 8.5C5.9 7.95 6.85 6.0 7.2 2.1Z" />
          <path d="M12.6 1.7C12.75 2.9 13.1 3.45 14.3 3.6C13.1 3.75 12.75 4.3 12.6 5.5C12.45 4.3 12.1 3.75 10.9 3.6C12.1 3.45 12.45 2.9 12.6 1.7Z" />
        </svg>
      )
    default: {
      const letter = props.name.trim().slice(0, 1).toUpperCase() || '?'
      return (
        <svg {...common} fill="none" stroke="currentColor">
          <rect x="1.5" y="1.5" width="13" height="13" rx="3" strokeWidth="1.35" />
          <text
            x="8"
            y="11.4"
            textAnchor="middle"
            fontSize="9.5"
            fontWeight="700"
            fill="currentColor"
            stroke="none"
          >
            {letter}
          </text>
        </svg>
      )
    }
  }
}
