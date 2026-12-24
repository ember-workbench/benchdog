/** The browser and the operating system of a user agent, as the replay page shows them. */
export interface UserAgentInfo {
  /** `Chrome`, `Edge`, `Firefox`, `Safari`, `Opera`, or `''` when it is not known. */
  browser: string
  /** The major version of the browser, or `''`. */
  browserVersion: string
  /** `macOS`, `Windows`, `iOS`, `Android`, `Linux`, `ChromeOS`, or `''`. */
  os: string
  /** The version of the operating system (`15`, `10.15`, `17.2`), or `''`. */
  osVersion: string
}

const MATCHERS: [string, RegExp][] = [
  ['Edge', /Edg(?:e|A|iOS)?\/(\d+)/],
  ['Opera', /OPR\/(\d+)/],
  ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /(?:Chrome|CriOS)\/(\d+)/],
  ['Safari', /Version\/(\d+)[.\d]* (?:Mobile\/\S+ )?Safari\//],
]

/** The browser and its major version of a user agent string, or `''` for each. */
function browserOf(userAgent: string): { browser: string; browserVersion: string } {
  for (const [browser, re] of MATCHERS) {
    const m = re.exec(userAgent)
    if (m) return { browser, browserVersion: m[1]! }
  }
  return { browser: '', browserVersion: '' }
}

const dotted = (text: string | undefined): string => (text ?? '').replace(/_/g, '.')

/** The version of Windows. `NT 10.0` is Windows 11 when the page sent platform version 13 or more. */
function windowsVersion(nt: string, platformVersion: string): string {
  if (nt !== '10.0') return nt
  return platformVersion && Number(platformVersion.split('.')[0]) >= 13 ? '11' : '10'
}

interface OsRule {
  pattern: RegExp
  os: string
  version: (match: RegExpExecArray, platformVersion: string) => string
}

const OS_RULES: OsRule[] = [
  {
    pattern: /(?:iPhone|iPad|iPod).*? OS (\d+(?:_\d+)*)/,
    os: 'iOS',
    version: m => dotted(m[1]),
  },
  {
    pattern: /Mac OS X (\d+(?:[._]\d+)*)/,
    os: 'macOS',
    version: (m, platformVersion) =>
      platformVersion ? platformVersion.split('.')[0]! : dotted(m[1]),
  },
  {
    pattern: /Windows NT (\d+\.\d+)/,
    os: 'Windows',
    version: (m, platformVersion) => windowsVersion(m[1]!, platformVersion),
  },
  { pattern: /Android (\d+(?:\.\d+)*)/, os: 'Android', version: m => m[1]! },
  { pattern: /CrOS/, os: 'ChromeOS', version: () => '' },
  { pattern: /Linux/, os: 'Linux', version: () => '' },
]

/**
 * The browser and the operating system of a user agent string. Browsers freeze the macOS
 * version in the user agent at 10.15, so a newer macOS shows as 10.15 unless the page sent
 * the real version (the high-entropy client hints) in `platformVersion`.
 */
export function userAgentInfo(userAgent: string, platformVersion = ''): UserAgentInfo {
  const info: UserAgentInfo = { ...browserOf(userAgent), os: '', osVersion: '' }
  for (const rule of OS_RULES) {
    const match = rule.pattern.exec(userAgent)
    if (!match) continue
    info.os = rule.os
    info.osVersion = rule.version(match, platformVersion)
    break
  }
  return info
}

/** The short device text of the replay list: `Chrome 131 · macOS`, or `''`. */
export function deviceName(userAgent: string): string {
  const { browser, browserVersion, os } = userAgentInfo(userAgent)
  const name = [browser, browserVersion].filter(Boolean).join(' ')
  return [name, os].filter(Boolean).join(' · ')
}

/**
 * The browser attributes of a RUM error record (OBSERVE.md section 8.4): the browser name and its
 * major version only, or no attribute when the browser is not known. The raw user agent is not
 * kept.
 */
export function browserAttributes(userAgent: string): Record<string, string> {
  const { browser, browserVersion } = browserOf(userAgent)
  return browser ? { 'user_agent.name': browser, 'user_agent.version': browserVersion } : {}
}
