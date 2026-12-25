import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function svgBase(size = 16, props: IconProps = {}) {
  const { size: _s, className, ...rest } = props
  return {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    className: className ? `wb-ico ${className}` : 'wb-ico',
    ...rest,
  }
}

export function PlusCircleIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 5.25v5.5M5.25 8h5.5" />
    </svg>
  )
}

export function ClockIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.75V8l2.25 1.4" />
    </svg>
  )
}

export function ToolboxIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <rect x="2" y="5" width="12" height="8.5" rx="1.75" />
      <path d="M5.5 5V3.75A1.25 1.25 0 0 1 6.75 2.5h2.5A1.25 1.25 0 0 1 10.5 3.75V5M2 8.75h12M6.75 8.75v1.5h2.5v-1.5" />
    </svg>
  )
}

export function BriefcaseIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 14, props)}>
      <rect x="2" y="4.5" width="12" height="9" rx="1.75" />
      <path d="M5.5 4.5V3.5A1.25 1.25 0 0 1 6.75 2.25h2.5A1.25 1.25 0 0 1 10.5 3.5v1" />
    </svg>
  )
}

export function CoordinatorGridIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 13, props)}>
      <rect x="2.25" y="2.25" width="4.5" height="4.5" rx="1" />
      <rect x="9.25" y="2.25" width="4.5" height="4.5" rx="1" />
      <rect x="2.25" y="9.25" width="4.5" height="4.5" rx="1" />
      <rect x="9.25" y="9.25" width="4.5" height="4.5" rx="1" />
    </svg>
  )
}

export function FolderIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 14, props)}>
      <path d="M2 4.25A1.25 1.25 0 0 1 3.25 3h3l1.3 1.5h5.2A1.25 1.25 0 0 1 14 5.75v6A1.25 1.25 0 0 1 12.75 13h-9.5A1.25 1.25 0 0 1 2 11.75v-7.5Z" />
    </svg>
  )
}

export function FolderOpenIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 14, props)}>
      <path d="M2 5.25A1.25 1.25 0 0 1 3.25 4h2.8l1.2 1.35h4.5A1.25 1.25 0 0 1 13 6.6v.65M2 12.25 3.35 7.6A1.25 1.25 0 0 1 4.55 6.7h9.2a1 1 0 0 1 .96 1.28l-1.26 4.27a1.25 1.25 0 0 1-1.2.9H3.15a1.15 1.15 0 0 1-1.15-1.15Z" />
    </svg>
  )
}

export function ServerIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 14, props)}>
      <rect x="2" y="2.5" width="12" height="4.5" rx="1.2" />
      <rect x="2" y="9" width="12" height="4.5" rx="1.2" />
      <circle cx="4.5" cy="4.75" r="0.6" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="11.25" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function CloudIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 14, props)}>
      <path d="M4.5 12.25h7.25a2.5 2.5 0 0 0 .45-4.96A3.75 3.75 0 0 0 5 6.3a2.75 2.75 0 0 0-.5 5.95Z" />
    </svg>
  )
}

export function MessageIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 14, props)}>
      <path d="M2.75 3.5h10.5c.69 0 1.25.56 1.25 1.25v5.5c0 .69-.56 1.25-1.25 1.25H6.5L3.5 14v-2.5h-.75c-.69 0-1.25-.56-1.25-1.25v-5.5c0-.69.56-1.25 1.25-1.25Z" />
    </svg>
  )
}

export function GearIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M13.2 8c0-.3-.03-.6-.08-.9l1.4-1.08-1.3-2.25-1.67.67a5.3 5.3 0 0 0-1.55-.9L9.75 1.8h-3.5L6 3.54a5.3 5.3 0 0 0-1.55.9l-1.67-.67-1.3 2.25L2.88 7.1a5.2 5.2 0 0 0 0 1.8l-1.4 1.08 1.3 2.25 1.67-.67c.47.39 1 .7 1.55.9l.25 1.74h3.5l.25-1.74c.55-.2 1.08-.51 1.55-.9l1.67.67 1.3-2.25-1.4-1.08c.05-.3.08-.6.08-.9Z" />
    </svg>
  )
}

export function SearchIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 14, props)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.4 10.4 13.8 13.8" />
    </svg>
  )
}

export function PanelLeftIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M6 2.5v11" />
    </svg>
  )
}

export function PuzzleIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <path d="M6.5 2.75a1.5 1.5 0 0 1 3 0V4h2.25A1.25 1.25 0 0 1 13 5.25V7.5h-1.25a1.5 1.5 0 0 0 0 3H13v2.25A1.25 1.25 0 0 1 11.75 14H4.25A1.25 1.25 0 0 1 3 12.75V5.25A1.25 1.25 0 0 1 4.25 4H6.5V2.75Z" />
    </svg>
  )
}

export function PlugIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.25a3.5 3.5 0 0 1-7 0V5.5ZM8 11.25v2.25" />
    </svg>
  )
}

export function SparklesIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <path d="M8 2.25 9.35 6.65 13.75 8 9.35 9.35 8 13.75 6.65 9.35 2.25 8 6.65 6.65 8 2.25Z" />
    </svg>
  )
}

export function HookIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <circle cx="10" cy="4.25" r="1.5" />
      <path d="M10 5.75v4.5a3 3 0 1 1-6 0v-.75l1.5 1" />
    </svg>
  )
}

export function SlidersIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <path d="M3 4.5h10M3 8h10M3 11.5h10" />
      <circle cx="6" cy="4.5" r="1.35" fill="var(--surface, #fff)" />
      <circle cx="10.5" cy="8" r="1.35" fill="var(--surface, #fff)" />
      <circle cx="7" cy="11.5" r="1.35" fill="var(--surface, #fff)" />
    </svg>
  )
}

export function RadioIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <circle cx="8" cy="8" r="1.25" fill="currentColor" stroke="none" />
      <path d="M5.4 5.4a3.7 3.7 0 0 0 0 5.2M10.6 5.4a3.7 3.7 0 0 1 0 5.2M3.3 3.3a6.6 6.6 0 0 0 0 9.4M12.7 3.3a6.6 6.6 0 0 1 0 9.4" />
    </svg>
  )
}

export function BrainIcon(props: IconProps) {
  return (
    <svg {...svgBase(props.size ?? 15, props)}>
      <path d="M8 3.25A2.5 2.5 0 0 0 4.25 5.4a2.3 2.3 0 0 0-.5 4.4 2.5 2.5 0 0 0 4.25 2.45m0-9a2.5 2.5 0 0 1 3.75 2.15 2.3 2.3 0 0 1 .5 4.4A2.5 2.5 0 0 1 8 12.25m0-9v9" />
    </svg>
  )
}
