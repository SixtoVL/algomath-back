export interface SceneElement {
  id: string
  updated?: number
  isDeleted?: boolean
  type?: string
  fileId?: string
  [key: string]: unknown
}

export interface SceneState {
  elements: SceneElement[]
  files: Record<string, unknown>
  deletedInkIds: string[]
}

function elementKey(element: SceneElement): string {
  return JSON.stringify(element)
}

function pickWinner(current: SceneElement, incoming: SceneElement): SceneElement {
  const currentUpdated = typeof current.updated === 'number' ? current.updated : 0
  const incomingUpdated = typeof incoming.updated === 'number' ? incoming.updated : 0
  if (incomingUpdated > currentUpdated) return incoming
  if (currentUpdated > incomingUpdated) return current
  return elementKey(incoming) > elementKey(current) ? incoming : current
}

function referencedFileIds(alive: SceneElement[]): Set<string> {
  const referenced = new Set<string>()
  for (const element of alive) {
    if (element.type === 'image' && typeof element.fileId === 'string') {
      referenced.add(element.fileId)
    }
  }
  return referenced
}

export function mergeScene(a: SceneState, b: SceneState): SceneState {
  const dead = new Set<string>([...a.deletedInkIds, ...b.deletedInkIds])
  for (const element of [...a.elements, ...b.elements]) {
    if (element.isDeleted === true && typeof element.id === 'string') dead.add(element.id)
  }

  const byId = new Map<string, SceneElement>()
  for (const element of [...a.elements, ...b.elements]) {
    if (typeof element.id !== 'string' || element.isDeleted === true) continue
    if (dead.has(element.id)) continue
    const existing = byId.get(element.id)
    byId.set(element.id, existing ? pickWinner(existing, element) : element)
  }
  const elements = [...byId.values()]

  const referenced = referencedFileIds(elements)
  const files: Record<string, unknown> = {}
  for (const [fileId, entry] of Object.entries({ ...a.files, ...b.files })) {
    if (referenced.has(fileId)) files[fileId] = entry
  }

  return { elements, files, deletedInkIds: [...dead] }
}
