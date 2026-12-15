export function DefaultStudioLogo({ size = 48 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <rect width="48" height="48" rx="12" fill="#0078d4" />
      <path
        d="M14 24C14 18.477 18.477 14 24 14V14C29.523 14 34 18.477 34 24V34H24C18.477 34 14 29.523 14 24V24Z"
        fill="white"
        fillOpacity="0.9"
      />
      <circle cx="24" cy="24" r="4" fill="#0078d4" />
    </svg>
  )
}
