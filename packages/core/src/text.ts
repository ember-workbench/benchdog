/** UTF-16 code unit order, as RFC 8785 section 3.2.3 requires. This is the default sort order. */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** The text with A to Z in lowercase, and each other character as it is. */
export const asciiLower = (text: string): string => text.replace(/[A-Z]/g, c => c.toLowerCase())

/** The UTF-8 encoder of this package. */
export const encoder = new TextEncoder()
