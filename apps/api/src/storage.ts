import { mkdir, writeFile, readFile, unlink } from 'fs/promises';
import { dirname, join, resolve } from 'path';

/**
 * Document storage behind an interface, mirroring the MessagingProvider pattern: a
 * LocalDiskStorage impl now (DB is local SQLite), swappable for a SupabaseStorage impl
 * later once the API is deployed — without touching the routes that use it.
 */
export interface DocumentStorage {
  /** Persist bytes under `key`. */
  save(key: string, data: Buffer): Promise<void>;
  /** Read bytes for `key`. */
  read(key: string): Promise<Buffer>;
  /** Delete `key` (no-op if already gone). */
  remove(key: string): Promise<void>;
}

/** Stores files on local disk under a root directory (default: apps/api/uploads). */
export class LocalDiskStorage implements DocumentStorage {
  private readonly root: string;

  constructor(root = resolve(process.cwd(), 'uploads')) {
    this.root = root;
  }

  /** Resolve `key` under root and guard against path traversal escaping the root. */
  private pathFor(key: string): string {
    const full = resolve(this.root, key);
    if (full !== this.root && !full.startsWith(this.root + (process.platform === 'win32' ? '\\' : '/'))) {
      throw new Error('invalid storage key');
    }
    return full;
  }

  async save(key: string, data: Buffer): Promise<void> {
    const full = this.pathFor(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, data);
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async remove(key: string): Promise<void> {
    await unlink(this.pathFor(key)).catch(() => {});
  }
}

/** Build a storage key namespaced per patient: `<patientId>/<unique>-<filename>`. */
export function buildStorageKey(patientId: string, fileName: string): string {
  const safe = fileName.replace(/[^\w.\-]+/g, '_').slice(-80);
  const unique = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  return join(patientId, `${unique}-${safe}`).replace(/\\/g, '/');
}
