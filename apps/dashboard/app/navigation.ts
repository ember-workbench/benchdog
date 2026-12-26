/**
 * The navigation of the dashboard (FR-20): four groups by job, in this order. RELEASE ships
 * changes, PRODUCT measures them, OBSERVE finds what broke (in the order of a triage), and TRUST
 * keeps the data and the changes in check.
 */

/** The counts of the badges, for the current environment. */
export interface NavCounts {
  /** The pending approvals. */
  approvals: number
  /** The new issues: open, with no status. */
  issues: number
  /** The migrations that need a person: a request that waits, or a status that is not active. */
  migrations: number
}

/** A link of the sidebar. */
export interface NavItem {
  /** The route of the page. */
  route: string
  label: string
  /** The `d` of the SVG path of its icon, on a 20 × 20 grid. */
  icon: string
  /** `true` for the link of the current page. */
  active: boolean
  /** The count of its badge, and the name of the badge ("3 pending"). No badge when 0. */
  count: number
  countLabel: string
  /** The `data-test-nav-<id>` of the link. */
  id: string
  /** The saved views under the link (FR-10 of the console workspace PRD). Only the current page has them. */
  views: NavView[]
}

/**
 * A saved view: a link to the list of a page with a filter in its query parameters, and the count
 * of the rows that the filter keeps. A view shows only when the dashboard can count its rows
 * (NFR-5 of the console workspace PRD).
 */
export interface NavView {
  label: string
  query: Record<string, string>
  count: number
}

/** A group of the sidebar. */
export interface NavGroup {
  /** `release`, `product`, `observe` or `trust`: the key of its open state in the browser. */
  id: string
  label: string
  /** `true` when it has the link of the current page: it is always open. */
  current: boolean
  items: NavItem[]
}

interface Page {
  route: string
  label: string
  icon: string
  /** The page needs the Observe routes of the backend. */
  observe?: true
  /** The page needs the Authz routes of the backend. */
  authz?: true
  /** The page needs the Migrate routes of the host. */
  migrate?: true
  /** The `data-test-nav-<id>` of the link, when it is not the route. */
  id?: string
  /** The count of its badge, and the noun of the badge name. */
  count?: { of: keyof NavCounts; noun: string }
}

const PERSON = 'M7 7a3 3 0 1 0 6 0a3 3 0 1 0-6 0M4 17c.7-3 3-4.5 6-4.5s5.3 1.5 6 4.5'

const GROUPS: { id: string; label: string; pages: Page[] }[] = [
  {
    id: 'release',
    label: 'Release',
    pages: [
      { route: 'index', label: 'Flags', icon: 'M4 17V3m0 1h9l-1.5 3L13 10H4' },
      {
        route: 'segments',
        label: 'Segments',
        icon: 'M5 8a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M10.5 8a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M3 16c.6-2.3 2.4-3.5 4.5-3.5s3.9 1.2 4.5 3.5M11 12.6c.6-.1 1.3-.1 2 0 2.1.3 3.5 1.5 4 3.4',
      },
      { route: 'audience', label: 'Audience', icon: PERSON },
      {
        route: 'approvals',
        label: 'Approvals',
        icon: 'M10 2.5 3.5 5v4.5c0 4 2.8 6.8 6.5 8 3.7-1.2 6.5-4 6.5-8V5L10 2.5ZM7 10l2 2 4-4',
        count: { of: 'approvals', noun: 'pending' },
      },
      { route: 'health', label: 'Health', icon: 'M2.5 10h3l2-5 4 10 2-5h4' },
      {
        route: 'migrations',
        label: 'Migrations',
        icon: 'M4 5.5c0-1.1 2.7-2 6-2s6 .9 6 2-2.7 2-6 2-6-.9-6-2ZM4 5.5v9c0 1.1 2.7 2 6 2s6-.9 6-2v-9M4 10c0 1.1 2.7 2 6 2s6-.9 6-2',
        migrate: true,
        count: { of: 'migrations', noun: 'to check' },
      },
    ],
  },
  {
    id: 'product',
    label: 'Product',
    pages: [
      { route: 'events', label: 'Events', icon: 'M3 15l4-5 3 3 4-6 3 4', observe: true },
      {
        route: 'experiments',
        label: 'Experiments',
        icon: 'M8 3v5l-4 8h12l-4-8V3M7 3h6',
        observe: true,
      },
    ],
  },
  {
    id: 'observe',
    label: 'Observe',
    pages: [
      {
        route: 'issues',
        label: 'Issues',
        icon: 'M10 3 2.5 16.5h15L10 3ZM10 8v4M10 14.5v.5',
        observe: true,
        count: { of: 'issues', noun: 'new' },
      },
      {
        route: 'replays',
        label: 'Replays',
        icon: 'M4.5 4h11a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5v-9A1.5 1.5 0 0 1 4.5 4ZM8.5 7.5l4 2.5-4 2.5z',
        observe: true,
      },
      { route: 'traces', label: 'Traces', icon: 'M3 5h8M6 10h8M9 15h8', observe: true },
      { route: 'code', label: 'Code', icon: 'm7 6-4 4 4 4M13 6l4 4-4 4', observe: true },
      { route: 'logs', label: 'Logs', icon: 'M4 4h12M4 8h12M4 12h8M4 16h10', observe: true },
      {
        route: 'alerts',
        label: 'Alerts',
        icon: 'M5 14V9a5 5 0 0 1 10 0v5l1.5 2h-13zM8.5 17.5a1.5 1.5 0 0 0 3 0',
        observe: true,
      },
    ],
  },
  {
    id: 'trust',
    label: 'Trust',
    pages: [
      {
        route: 'privacy',
        label: 'Privacy',
        icon: 'M6 9h8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1ZM7 9V6.5a3 3 0 0 1 6 0V9',
        observe: true,
      },
      { route: 'consent', label: 'Consent', icon: 'M4 10.5 8 14l8-8', observe: true },
      { route: 'subjects', label: 'Data requests', icon: PERSON, observe: true },
      { route: 'audit', label: 'Audit log', icon: 'M5 2.5h7l3.5 3.5v11.5H5zM8 9h5M8 12h5M8 15h3' },
      {
        route: 'access.users',
        label: 'Access',
        icon: 'M5.5 9h9a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 4 16v-5.5A1.5 1.5 0 0 1 5.5 9ZM7 9V6.5a3 3 0 0 1 6 0V9',
        authz: true,
        id: 'access',
      },
    ],
  },
]

/** The link of each page that has no link of its own: a flag is under Flags, a replay under Replays. */
const SECTION: Record<string, string> = {
  flag: 'index',
  'new-flag': 'index',
  'new-experiment': 'experiments',
  'new-alert-rule': 'alerts',
  'new-alert-channel': 'alerts',
  releases: 'issues',
  issue: 'issues',
  migration: 'migrations',
  replay: 'replays',
  trace: 'traces',
  experiment: 'experiments',
  'events-schema': 'events',
}

/** The route of the link that a route is under: `replay` is under `replays`. */
export function sectionOf(route: string): string {
  const top = route.split('.')[0] ?? route
  return SECTION[top] ?? top
}

/**
 * The groups of the sidebar: only the pages that the backend has (`observe`, `authz`, `migrate`), each
 * group with at least one page. `current` is the name of the current route.
 */
export function navGroups({
  observe,
  authz = false,
  migrate = false,
  current,
  counts,
  views = [],
}: {
  observe: boolean
  authz?: boolean
  migrate?: boolean
  current: string
  counts: NavCounts
  /** The saved views of the current page. */
  views?: NavView[]
}): NavGroup[] {
  const has = (page: Page) =>
    (observe || !page.observe) && (authz || !page.authz) && (migrate || !page.migrate)
  return GROUPS.map(group => {
    const items = group.pages.filter(has).map(page => navItem(page, { current, counts, views }))
    return { id: group.id, label: group.label, current: items.some(i => i.active), items }
  }).filter(group => group.items.length > 0)
}

/** The count of a page, with its words for a screen reader. */
function countOf(page: Page, counts: NavCounts): { count: number; countLabel: string } {
  if (!page.count) return { count: 0, countLabel: '' }
  const count = counts[page.count.of]
  return { count, countLabel: count > 0 ? `${count} ${page.count.noun}` : '' }
}

function navItem(
  page: Page,
  { current, counts, views }: { current: string; counts: NavCounts; views: NavView[] },
): NavItem {
  const active = sectionOf(page.route) === sectionOf(current)
  return {
    route: page.route,
    label: page.label,
    icon: page.icon,
    active,
    ...countOf(page, counts),
    id: page.id ?? (page.route === 'index' ? 'flags' : page.route),
    // Only the list itself: the views are filters of its list, not of a page under it.
    views: active && page.route === current ? views : [],
  }
}

/**
 * The line of the live banner of a protected environment on each page, from its board. A page
 * whose saves do not go to Approvals in the build (NFR-5) gets the line of the read-only boards.
 */
const PROTECTED_LINES: Record<string, string> = {
  index: 'Protected. Changes go to Approvals first.',
  flag: 'Protected. A save makes a change request in Approvals.',
  'new-flag': 'Protected. A save makes a change request in Approvals.',
  segments: 'Protected. A save makes a change request in Approvals.',
  approvals: 'Protected. Changes here wait for a second person.',
}

/**
 * The line of the live banner (FR-10 of the console workspace PRD) on the page of `route`: a
 * protected environment sends the changes of flags and segments to Approvals; another live
 * environment changes at once.
 */
export function liveLine(isProtected: boolean, route = 'index'): string {
  return isProtected
    ? (PROTECTED_LINES[route] ?? 'Protected environment.')
    : 'Live. Changes reach users at once.'
}
