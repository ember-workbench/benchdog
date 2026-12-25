// Deep links that open a file at a line in a local editor.

export const EDITORS = [
  { id: 'vscode', name: 'VS Code' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'zed', name: 'Zed' },
  { id: 'rubymine', name: 'RubyMine' },
  { id: 'webstorm', name: 'WebStorm' },
  { id: 'sublime', name: 'Sublime Text' },
] as const

export type EditorId = (typeof EDITORS)[number]['id']

export const isEditor = (id: unknown): id is EditorId => EDITORS.some(e => e.id === id)

/** VS Code, Cursor and Zed have the same form of link. */
const hasFileLink = (editor: EditorId): editor is 'vscode' | 'cursor' | 'zed' =>
  ['vscode', 'cursor', 'zed'].includes(editor)

/** The link that opens `root/file` at `line` in the editor. */
export function editorLink(editor: EditorId, root: string, file: string, line: number): string {
  const joined = `${root.replace(/[\\/]+$/, '')}/${file}`.replace(/\\/g, '/')
  const abs = joined.startsWith('/') ? joined : `/${joined}`
  // encodeURI keeps "#" and "?", which would end the path.
  const path = encodeURI(abs).replace(/[#?]/g, encodeURIComponent)
  const query = encodeURIComponent(abs)
  if (hasFileLink(editor)) return `${editor}://file${path}:${line}`
  switch (editor) {
    case 'rubymine':
      return `x-mine://open?file=${query}&line=${line}`
    case 'webstorm':
      return `webstorm://open?file=${query}&line=${line}`
    case 'sublime':
      return `subl://open?url=${encodeURIComponent(`file://${abs}`)}&line=${line}`
  }
}
