import { promises as fs } from 'node:fs'
import path from 'node:path'

export interface StoredFile {
  storageKey: string
  absolutePath: string
}

export interface StorageProvider {
  save(buffer: Buffer, filename: string): Promise<StoredFile>
  remove(storageKey: string): Promise<void>
}

function sanitizeFilename(filename: string): string {
  return path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_')
}

export class LocalStorageProvider implements StorageProvider {
  constructor(private readonly uploadDir: string) {}

  async save(buffer: Buffer, filename: string): Promise<StoredFile> {
    await fs.mkdir(this.uploadDir, { recursive: true })
    const safe = sanitizeFilename(filename)
    const storageKey = `${Date.now()}-${safe}`
    const absolutePath = path.join(this.uploadDir, storageKey)
    await fs.writeFile(absolutePath, buffer)
    return { storageKey, absolutePath }
  }

  async remove(storageKey: string): Promise<void> {
    const absolutePath = path.join(this.uploadDir, path.basename(storageKey))
    await fs.unlink(absolutePath)
  }
}
