// What the RUM core and the replay both need from the page. Not a part of the public API.

/** Random hex of `bytes` bytes: the ids of spans, traces and replays. */
export const randomHex = (bytes: number): string =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('')

/** The window, and what to undo at the stop. */
interface Page {
  readonly win: typeof globalThis & Window
  readonly cleanups: (() => void)[]
}

/** Adds a listener to the window (or the document, for its event), and the removal to the cleanups. */
export function on(c: Page, type: string, handler: (event: never) => void, capture?: boolean) {
  const target: EventTarget | undefined = type === 'visibilitychange' ? c.win.document : c.win
  target?.addEventListener?.(type, handler as EventListener, capture)
  c.cleanups.push(() => target?.removeEventListener?.(type, handler as EventListener, capture))
}
