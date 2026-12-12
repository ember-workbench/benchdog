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

/**
 * The browser and the operating system of a user agent string. Browsers freeze the macOS
 * version in the user agent at 10.15, so a newer macOS shows as 10.15 unless the page sent
 * the real version (the high-entropy client hints) in `platformVersion`.
 */
export function userAgentInfo(userAgent: string, platformVersion = ''): UserAgentInfo {
  const info: UserAgentInfo = { ...browserOf(userAgent), os: '', osVersion: '' }
  const version = (text: string | undefined) => (text ?? '').replace(/_/g, '.')
  let m: RegExpExecArray | null
  if ((m = /(?:iPhone|iPad|iPod).*? OS (\d+(?:_\d+)*)/.exec(userAgent))) {
    info.os = 'iOS'
    info.osVersion = version(m[1])
  } else if ((m = /Mac OS X (\d+(?:[._]\d+)*)/.exec(userAgent))) {
    info.os = 'macOS'
    info.osVersion = platformVersion ? platformVersion.split('.')[0]! : version(m[1])
  } else if ((m = /Windows NT (\d+\.\d+)/.exec(userAgent))) {
    info.os = 'Windows'
    info.osVersion =
      m[1] === '10.0'
        ? platformVersion && Number(platformVersion.split('.')[0]) >= 13
          ? '11'
          : '10'
        : m[1]!
  } else if ((m = /Android (\d+(?:\.\d+)*)/.exec(userAgent))) {
    info.os = 'Android'
    info.osVersion = m[1]!
  } else if (/CrOS/.test(userAgent)) {
    info.os = 'ChromeOS'
  } else if (/Linux/.test(userAgent)) {
    info.os = 'Linux'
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
