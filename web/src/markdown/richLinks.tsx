import React from 'react'

export type GitHubLinkKind =
  | 'pr'
  | 'issue'
  | 'commit'
  | 'discussion'
  | 'release'
  | 'actions'
  | 'file'
  | 'repo'
  | 'other'

export type GitHubLinkInfo = {
  kind: GitHubLinkKind
  owner?: string
  repo?: string
  /** Compact primary label, e.g. `claude-code#1801` or `Esonhugh/claude-code`. */
  label: string
  /** Optional secondary label, e.g. `Comment 8036970554`, `Files`, `Run #123`. */
  detail?: string
  url: string
}

const RESERVED_TOP = new Set([
  'about',
  'account',
  'apps',
  'codespaces',
  'collections',
  'contact',
  'copilot',
  'customer-stories',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'gists',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'organizations',
  'orgs',
  'pricing',
  'pulls',
  'readme',
  'search',
  'security',
  'sessions',
  'settings',
  'signup',
  'site',
  'sponsors',
  'stars',
  'team',
  'topics',
  'trending',
])

function commentDetail(hash: string): string | undefined {
  const clean = hash.replace(/^#/, '')
  if (!clean) return undefined
  const issueComment = /^issuecomment-(\d+)$/.exec(clean)
  if (issueComment) return `Comment ${issueComment[1]}`
  const discComment = /^discussioncomment-(\d+)$/.exec(clean)
  if (discComment) return `Comment ${discComment[1]}`
  const reviewComment = /^(?:discussion_r|r)(\d+)$/.exec(clean)
  if (reviewComment) return `Review ${reviewComment[1]}`
  const prReview = /^pullrequestreview-(\d+)$/.exec(clean)
  if (prReview) return `Review ${prReview[1]}`
  return undefined
}

/** Parses `https://github.com/...` URLs into rich semantic badge metadata for PRs, issues, commits, and repos. */
export function parseGitHubUrl(href: string): GitHubLinkInfo | undefined {
  let parsed: URL
  try {
    parsed = new URL(href)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  const host = parsed.hostname.toLowerCase()
  if (host !== 'github.com' && host !== 'www.github.com') return undefined

  const segs = parsed.pathname.split('/').filter(Boolean)
  if (segs.length >= 2 && !RESERVED_TOP.has(segs[0]!.toLowerCase())) {
    const owner = segs[0]!
    const repo = segs[1]!
    const section = segs[2]
    const target = segs[3]
    const sub = segs[4]

    if (section === 'pull' && target && /^\d+$/.test(target)) {
      const hashDetail = commentDetail(parsed.hash)
      const subDetail =
        sub === 'files'
          ? 'Files'
          : sub === 'commits'
            ? 'Commits'
            : sub === 'checks'
              ? 'Checks'
              : undefined
      return {
        kind: 'pr',
        owner,
        repo,
        label: `${repo}#${target}`,
        detail: hashDetail ?? subDetail,
        url: href,
      }
    }

    if (section === 'issues' && target && /^\d+$/.test(target)) {
      return {
        kind: 'issue',
        owner,
        repo,
        label: `${repo}#${target}`,
        detail: commentDetail(parsed.hash),
        url: href,
      }
    }

    if (section === 'discussions' && target && /^\d+$/.test(target)) {
      return {
        kind: 'discussion',
        owner,
        repo,
        label: `${repo}#${target}`,
        detail: commentDetail(parsed.hash),
        url: href,
      }
    }

    if (section === 'commit' && target && /^[0-9a-f]{7,40}$/i.test(target)) {
      return {
        kind: 'commit',
        owner,
        repo,
        label: `${repo}@${target.slice(0, 7)}`,
        detail: commentDetail(parsed.hash),
        url: href,
      }
    }

    if (section === 'releases' && target === 'tag' && sub) {
      let tag = sub
      try {
        tag = decodeURIComponent(sub)
      } catch {
        // Keep raw tag segment if malformed percent-encoding.
      }
      return {
        kind: 'release',
        owner,
        repo,
        label: repo,
        detail: tag,
        url: href,
      }
    }

    if (section === 'actions' && target === 'runs' && sub && /^\d+$/.test(sub)) {
      return {
        kind: 'actions',
        owner,
        repo,
        label: repo,
        detail: `Run #${sub}`,
        url: href,
      }
    }

    if ((section === 'blob' || section === 'tree') && segs.length >= 5) {
      const tail = segs.at(-1)!
      const lineHash = /^#L\d+(?:-L?\d+)?$/.test(parsed.hash) ? parsed.hash.slice(1) : undefined
      return {
        kind: 'file',
        owner,
        repo,
        label: `${repo}/${tail}`,
        detail: lineHash,
        url: href,
      }
    }

    if (segs.length === 2) {
      return {
        kind: 'repo',
        owner,
        repo,
        label: `${owner}/${repo}`,
        url: href,
      }
    }
  }

  return {
    kind: 'other',
    label: parsed.pathname.replace(/^\/+/, '') || 'github.com',
    url: href,
  }
}

/** True when link label text is just the raw URL (e.g. a GFM autolink) so compact badge formatting should replace it. */
export function isBareUrlText(text: string, href: string): boolean {
  const norm = (s: string) => s.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  return norm(text) === norm(href)
}

/** Compact inline Octicon-style SVG glyph for GitHub links (PR, Issue, Commit, Discussion, Release, Actions, Octocat). */
export function GitHubIcon({ kind, size = 14 }: { kind: GitHubLinkKind; size?: number }) {
  const props = {
    className: `gh-ico gh-${kind}`,
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'currentColor',
    'aria-hidden': true as const,
  }
  switch (kind) {
    case 'pr':
      return (
        <svg {...props}>
          <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
        </svg>
      )
    case 'issue':
      return (
        <svg {...props}>
          <path d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />
          <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z" />
        </svg>
      )
    case 'commit':
      return (
        <svg {...props}>
          <path d="M11.93 8.5a4.002 4.002 0 0 1-7.86 0H.75a.75.75 0 0 1 0-1.5h3.32a4.002 4.002 0 0 1 7.86 0h3.32a.75.75 0 0 1 0 1.5Zm-1.43-.75a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z" />
        </svg>
      )
    case 'discussion':
      return (
        <svg {...props}>
          <path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z" />
        </svg>
      )
    case 'release':
      return (
        <svg {...props}>
          <path d="M1 7.775V2.75C1 1.784 1.784 1 2.75 1h5.025c.464 0 .91.184 1.238.513l6.25 6.25a1.75 1.75 0 0 1 0 2.474l-5.026 5.026a1.75 1.75 0 0 1-2.474 0l-6.25-6.25A1.752 1.752 0 0 1 1 7.775Zm1.5 0c0 .066.026.13.073.177l6.25 6.25a.25.25 0 0 0 .354 0l5.025-5.025a.25.25 0 0 0 0-.354l-6.25-6.25a.25.25 0 0 0-.177-.073H2.75a.25.25 0 0 0-.25.25ZM6 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z" />
        </svg>
      )
    case 'actions':
      return (
        <svg {...props}>
          <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm4.879-2.773 4.264 2.559a.25.25 0 0 1 0 .428l-4.264 2.559A.25.25 0 0 1 6 10.559V5.442a.25.25 0 0 1 .379-.215Z" />
        </svg>
      )
    case 'file':
      return (
        <svg {...props}>
          <path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z" />
        </svg>
      )
    default:
      return (
        <svg {...props}>
          <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
        </svg>
      )
  }
}

/** Crisp crosshair/target icon for "Locate in Workspace" actions. */
export function LocateIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      className="locate-ico"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="4.2" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
      <path d="M8 1.5v2.1M8 12.4v2.1M1.5 8h2.1M12.4 8h2.1" />
    </svg>
  )
}

export type UrlSegment = { text: string } | { url: string }

/** Splits plain text into literal text runs and safe `http(s)://` URLs (stripping trailing punctuation). */
export function splitTextUrls(text: string): UrlSegment[] {
  const out: UrlSegment[] = []
  const re = /https?:\/\/[^\s<>"'`\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let raw = m[0]
    while (raw.length > 0 && /[.,;:!?\]}>]$/.test(raw)) {
      raw = raw.slice(0, -1)
    }
    while (raw.endsWith(')') && (raw.match(/\(/g)?.length ?? 0) < (raw.match(/\)/g)?.length ?? 0)) {
      raw = raw.slice(0, -1)
    }
    let valid = false
    try {
      const parsed = new URL(raw)
      valid = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      valid = false
    }
    if (!valid) continue
    if (m.index > last) out.push({ text: text.slice(last, m.index) })
    out.push({ url: raw })
    last = m.index + raw.length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}
