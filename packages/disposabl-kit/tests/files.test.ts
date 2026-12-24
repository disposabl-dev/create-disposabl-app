import { describe, expect, test } from 'bun:test'
import { sweepBlobs } from '../server/files/crons'
import {
  deleteFiles,
  deleteUserFiles,
  fileInfo,
  generateUploadUrl,
  getFile,
  getFileUrl,
  readUploadKey,
} from '../server/files/lib'
import { fileApi } from '../server/lib/files'

type FileDoc = {
  _id: string
  _creationTime: number
  userId: string
  bucket?: string
  contentType?: string
  disposition?: string
  uploadKey?: string
  storageId?: string
  state: 'pending' | 'ready' | 'deleting'
  cleanupAt?: number
}

type StorageDoc = {
  _id: string
  _creationTime: number
  contentType?: string
  size: number
}

function createFilesMockCtx(opts?: {
  files?: FileDoc[]
  storageDocs?: StorageDoc[]
  storageUrls?: Record<string, string>
  scanDoc?: { _id: string; scannedBefore: number } | null
}) {
  let nextId = 1
  const files = new Map<string, FileDoc>((opts?.files ?? []).map((doc) => [doc._id, { ...doc }]))
  const storageDocs = new Map<string, StorageDoc>((opts?.storageDocs ?? []).map((doc) => [doc._id, { ...doc }]))
  const storageUrls = new Map<string, string>(Object.entries(opts?.storageUrls ?? {}))
  let scanDoc = opts?.scanDoc ? { ...opts.scanDoc } : null

  const deletedStorage: string[] = []
  const scheduled: Array<{ delay: number; fn: unknown; args: unknown }> = []
  let systemGetCount = 0

  const queryFiles = (indexName?: string, builder?: (q: any) => any) => {
    const filters: Array<(doc: FileDoc) => boolean> = []
    if (builder) {
      const q = {
        eq(field: keyof FileDoc, value: unknown) {
          filters.push((doc) => doc[field] === value)
          return q
        },
        gt(field: keyof FileDoc, value: unknown) {
          filters.push((doc) => typeof doc[field] === 'number' && (doc[field] as number) > (value as number))
          return q
        },
        lte(field: keyof FileDoc, value: unknown) {
          filters.push((doc) => typeof doc[field] === 'number' && (doc[field] as number) <= (value as number))
          return q
        },
      }
      builder(q)
    }
    const matching = () => [...files.values()].filter((doc) => filters.every((fn) => fn(doc)))
    void indexName
    return {
      first: async () => matching()[0] ?? null,
      take: async (n: number) => matching().slice(0, n),
      paginate: async ({ numItems, cursor }: { numItems: number; cursor: string | null }) => {
        const start = cursor ? Number(cursor) : 0
        const all = matching()
        const page = all.slice(start, start + numItems)
        const next = start + page.length
        return {
          page,
          isDone: next >= all.length,
          continueCursor: String(next),
        }
      },
    }
  }

  const queryStorage = (builder?: (q: any) => any) => {
    const filters: Array<(doc: StorageDoc) => boolean> = []
    if (builder) {
      const q = {
        gte(field: keyof StorageDoc, value: number) {
          filters.push((doc) => (doc[field] as number) >= value)
          return q
        },
        lt(field: keyof StorageDoc, value: number) {
          filters.push((doc) => (doc[field] as number) < value)
          return q
        },
      }
      builder(q)
    }
    const matching = () => [...storageDocs.values()].filter((doc) => filters.every((fn) => fn(doc)))
    return {
      paginate: async ({ numItems, cursor }: { numItems: number; cursor: string | null }) => {
        const start = cursor ? Number(cursor) : 0
        const all = matching()
        const page = all.slice(start, start + numItems)
        const next = start + page.length
        return {
          page,
          isDone: next >= all.length,
          continueCursor: String(next),
        }
      },
    }
  }

  const ctx: any = {
    db: {
      normalizeId: (table: string, id: string) => (table === 'files' && files.has(id) ? id : null),
      get: async (table: string, id: string) => (table === 'files' ? files.get(id) ?? null : null),
      insert: async (table: string, value: any) => {
        if (table === 'storageScan') {
          scanDoc = { _id: 'scan_1', ...value }
          return 'scan_1'
        }
        const id = `file_${nextId++}`
        files.set(id, { _id: id, _creationTime: Date.now(), ...value })
        return id
      },
      patch: async (table: string, id: string, patch: Record<string, unknown>) => {
        if (table === 'storageScan' && scanDoc) {
          scanDoc = { ...scanDoc, ...patch } as any
          return
        }
        const existing = files.get(id)
        if (!existing) throw new Error(`Missing ${id}`)
        const updated: Record<string, unknown> = { ...existing }
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete updated[k]
          else updated[k] = v
        }
        files.set(id, updated as FileDoc)
      },
      delete: async (table: string, id: string) => {
        if (table === 'files') files.delete(id)
      },
      query: (table: string) => {
        if (table === 'storageScan') {
          return {
            first: async () => scanDoc,
          }
        }
        return {
          withIndex: (indexName: string, builder: (q: any) => any) => queryFiles(indexName, builder),
        }
      },
      system: {
        normalizeId: (table: string, id: string) => (table === '_storage' && storageDocs.has(id) ? id : null),
        get: async (_table: string, id: string) => {
          systemGetCount++
          return storageDocs.get(id) ?? null
        },
        query: (_table: string) => ({
          withIndex: (_indexName: string, builder: (q: any) => any) => queryStorage(builder),
        }),
      },
    },
    storage: {
      generateUploadUrl: async () => 'https://convex.upload/post-url',
      getUrl: async (storageId: string) => storageUrls.get(storageId) ?? null,
      delete: async (storageId: string) => {
        deletedStorage.push(storageId)
        storageDocs.delete(storageId)
      },
    },
    scheduler: {
      runAfter: async (delay: number, fn: unknown, args: unknown) => {
        scheduled.push({ delay, fn, args })
        return `sched_${scheduled.length}`
      },
    },
  }

  return {
    ctx,
    files,
    storageDocs,
    deletedStorage,
    scheduled,
    getSystemGetCount: () => systemGetCount,
    getScanDoc: () => scanDoc,
  }
}

describe('files component (@disposabl/kit/server/files)', () => {
  test('generateUploadUrl normalizes contentType to lowercase and strips parameters', async () => {
    const { ctx, files } = createFilesMockCtx()

    const res1 = await (generateUploadUrl as any)._handler(ctx, {
      userId: 'user_1',
      contentType: '  Image/PNG; charset=utf-8 ',
    })
    expect(res1.method).toBe('POST')
    expect(res1.url).toBe('https://convex.upload/post-url')
    expect(res1.contentType.startsWith('image/png; disposabl-upload=')).toBe(true)
    expect(readUploadKey(res1.contentType)).toBe(files.get(res1.fileId)?.uploadKey)

    const resDefault = await (generateUploadUrl as any)._handler(ctx, { userId: 'user_1' })
    expect(resDefault.contentType.startsWith('application/octet-stream; disposabl-upload=')).toBe(true)

    await expect(
      (generateUploadUrl as any)._handler(ctx, { userId: 'user_1', contentType: 'not-a-valid-mime' }),
    ).rejects.toThrow('Invalid content type')
    await expect(
      (generateUploadUrl as any)._handler(ctx, { userId: 'user_1', contentType: `${'a'.repeat(252)}/png` }),
    ).rejects.toThrow('Invalid content type')
  })

  test('generateUploadUrl validates and trims disposition to block S3 header injection', async () => {
    const { ctx, files } = createFilesMockCtx()

    const trimmed = await (generateUploadUrl as any)._handler(ctx, {
      userId: 'user_1',
      contentType: 'application/pdf',
      disposition: '  attachment; filename="invoice.pdf"  ',
    })
    expect(files.get(trimmed.fileId)?.disposition).toBe('attachment; filename="invoice.pdf"')

    const blank = await (generateUploadUrl as any)._handler(ctx, {
      userId: 'user_1',
      contentType: 'application/pdf',
      disposition: '   ',
    })
    expect(files.get(blank.fileId)?.disposition).toBeUndefined()

    await expect(
      (generateUploadUrl as any)._handler(ctx, {
        userId: 'user_1',
        disposition: 'inline\r\nX-Injected: evil',
      }),
    ).rejects.toThrow('Invalid content disposition')

    await expect(
      (generateUploadUrl as any)._handler(ctx, {
        userId: 'user_1',
        disposition: 'inline\x00null',
      }),
    ).rejects.toThrow('Invalid content disposition')

    await expect(
      (generateUploadUrl as any)._handler(ctx, {
        userId: 'user_1',
        disposition: 'a'.repeat(513),
      }),
    ).rejects.toThrow('Invalid content disposition')
  })

  test('generateUploadUrl signs R2 PUT URL with normalized lowercase contentType and trimmed disposition', async () => {
    const prev = {
      R2_BUCKET: process.env.R2_BUCKET,
      R2_ENDPOINT: process.env.R2_ENDPOINT,
      R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    }
    process.env.R2_BUCKET = 'uploads'
    process.env.R2_ENDPOINT = 'https://example.r2.cloudflarestorage.com'
    process.env.R2_ACCESS_KEY_ID = 'AKIAEXAMPLE'
    process.env.R2_SECRET_ACCESS_KEY = 'secret-example-key'
    try {
      const { ctx, files } = createFilesMockCtx()
      const res = await (generateUploadUrl as any)._handler(ctx, {
        userId: 'user_1',
        contentType: 'Image/WebP; quality=80',
        disposition: '  inline  ',
      })
      expect(res.method).toBe('PUT')
      expect(res.contentType).toBe('image/webp')
      expect(res.url).toContain('https://example.r2.cloudflarestorage.com/uploads/files/')
      expect(files.get(res.fileId)?.contentType).toBe('image/webp')
      expect(files.get(res.fileId)?.disposition).toBe('inline')
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  test('getFileUrl returns download URL without reading _storage metadata, while fileInfo reads metadata', async () => {
    const { ctx, getSystemGetCount } = createFilesMockCtx({
      files: [
        {
          _id: 'file_1',
          _creationTime: 1000,
          userId: 'user_1',
          storageId: 'blob_1',
          state: 'ready',
        },
        {
          _id: 'file_deleting',
          _creationTime: 1000,
          userId: 'user_1',
          storageId: 'blob_1',
          state: 'deleting',
        },
      ],
      storageDocs: [
        {
          _id: 'blob_1',
          _creationTime: 1000,
          contentType: 'Image/PNG; disposabl-upload=abc',
          size: 4096,
        },
      ],
      storageUrls: { blob_1: 'https://cdn.example/blob_1' },
    })

    const url = await (getFileUrl as any)._handler(ctx, { fileId: 'file_1', userId: 'user_1' })
    expect(url).toBe('https://cdn.example/blob_1')
    expect(getSystemGetCount()).toBe(0)

    await expect((getFileUrl as any)._handler(ctx, { fileId: 'file_1', userId: 'other_user' })).rejects.toThrow(
      'File not found',
    )
    await expect((getFileUrl as any)._handler(ctx, { fileId: 'file_deleting', userId: 'user_1' })).rejects.toThrow(
      'File not found',
    )

    const info = await (fileInfo as any)._handler(ctx, { fileId: 'file_1', userId: 'user_1' })
    expect(info).toEqual({
      url: 'https://cdn.example/blob_1',
      contentType: 'image/png',
      size: 4096,
    })
    expect(getSystemGetCount()).toBe(1)
  })

  test('getFile attaches matching POST blob on first read and rejects mismatched upload keys', async () => {
    const { ctx, files } = createFilesMockCtx({
      files: [
        {
          _id: 'file_pending',
          _creationTime: 1000,
          userId: 'user_1',
          uploadKey: 'key-123',
          state: 'pending',
          cleanupAt: 999999,
        },
      ],
      storageDocs: [
        { _id: 'blob_good', _creationTime: 1000, contentType: 'text/plain; disposabl-upload=key-123', size: 12 },
        { _id: 'blob_bad', _creationTime: 1000, contentType: 'text/plain; disposabl-upload=wrong', size: 12 },
      ],
      storageUrls: { blob_good: 'https://cdn.example/blob_good' },
    })

    await expect(
      (getFile as any)._handler(ctx, { fileId: 'file_pending', userId: 'user_1', storageId: 'blob_bad' }),
    ).rejects.toThrow('Upload does not match file')

    const url = await (getFile as any)._handler(ctx, {
      fileId: 'file_pending',
      userId: 'user_1',
      storageId: 'blob_good',
    })
    expect(url).toBe('https://cdn.example/blob_good')
    expect(files.get('file_pending')).toMatchObject({ state: 'ready', storageId: 'blob_good' })
    expect(files.get('file_pending')?.uploadKey).toBeUndefined()
  })

  test('deleteFiles and deleteUserFiles remove owned Convex files and blobs cleanly', async () => {
    const { ctx, files, deletedStorage } = createFilesMockCtx({
      files: [
        { _id: 'f1', _creationTime: 1, userId: 'user_1', storageId: 'b1', state: 'ready' },
        { _id: 'f2', _creationTime: 2, userId: 'user_1', storageId: 'b2', state: 'ready' },
        { _id: 'f3', _creationTime: 3, userId: 'user_2', storageId: 'b3', state: 'ready' },
      ],
      storageDocs: [
        { _id: 'b1', _creationTime: 1, size: 10 },
        { _id: 'b2', _creationTime: 2, size: 20 },
        { _id: 'b3', _creationTime: 3, size: 30 },
      ],
    })

    const count = await (deleteFiles as any)._handler(ctx, {
      userId: 'user_1',
      fileIds: ['f1', 'f1', 'f3', 'missing'],
    })
    expect(count).toBe(1)
    expect(files.has('f1')).toBe(false)
    expect(files.has('f2')).toBe(true)
    expect(files.has('f3')).toBe(true)
    expect(deletedStorage).toEqual(['b1'])

    await (deleteUserFiles as any)._handler(ctx, { userId: 'user_1' })
    expect(files.has('f2')).toBe(false)
    expect(files.has('f3')).toBe(true)
    expect(deletedStorage).toEqual(['b1', 'b2'])
  })

  test('sweepBlobs processes blobs in parallel, attaches pending uploads once, and removes orphans', async () => {
    const { ctx, files, deletedStorage, getScanDoc } = createFilesMockCtx({
      files: [
        { _id: 'f_pending', _creationTime: 100, userId: 'u1', uploadKey: 'k1', state: 'pending', cleanupAt: 5000 },
        { _id: 'f_attached', _creationTime: 100, userId: 'u1', storageId: 'b_attached', state: 'ready' },
      ],
      storageDocs: [
        { _id: 'b_attached', _creationTime: 200, contentType: 'image/png', size: 50 },
        { _id: 'b_recover_1', _creationTime: 210, contentType: 'image/png; disposabl-upload=k1', size: 60 },
        { _id: 'b_recover_dup', _creationTime: 220, contentType: 'image/png; disposabl-upload=k1', size: 60 },
        { _id: 'b_orphan', _creationTime: 230, contentType: 'image/png; disposabl-upload=unknown', size: 70 },
      ],
    })

    await (sweepBlobs as any)._handler(ctx, { before: 1000 })
    expect(files.get('f_pending')).toMatchObject({ state: 'ready', storageId: 'b_recover_1' })
    expect(deletedStorage.sort()).toEqual(['b_orphan', 'b_recover_dup'])
    expect(getScanDoc()?.scannedBefore).toBe(1000)
  })
})

describe('fileApi wrapper (@disposabl/kit/server/lib/files)', () => {
  const fakeComponent = {
    lib: {
      generateUploadUrl: 'files:lib:generateUploadUrl',
      getFile: 'files:lib:getFile',
      getFileUrl: 'files:lib:getFileUrl',
      fileInfo: 'files:lib:fileInfo',
      deleteFiles: 'files:lib:deleteFiles',
      deleteUserFiles: 'files:lib:deleteUserFiles',
    },
  } as any

  const api = fileApi(fakeComponent)

  function createAuthWrapperCtx(userId: string | null) {
    const queryCalls: Array<{ fn: unknown; args: unknown }> = []
    const mutationCalls: Array<{ fn: unknown; args: unknown }> = []
    const ctx: any = {
      auth: {
        getUserIdentity: async () => (userId ? { subject: 'sess_1' } : null),
      },
      runQuery: async (fn: unknown, args: unknown) => {
        if (typeof args === 'object' && args !== null && 'sessionId' in args) {
          return userId ? { userId } : null
        }
        queryCalls.push({ fn, args })
        if (fn === fakeComponent.lib.getFileUrl) return 'https://cdn.example/fast-url'
        if (fn === fakeComponent.lib.fileInfo) {
          return { url: 'https://cdn.example/fast-url', contentType: 'image/png', size: 1234 }
        }
        return null
      },
      runMutation: async (fn: unknown, args: unknown) => {
        mutationCalls.push({ fn, args })
        if (fn === fakeComponent.lib.generateUploadUrl) {
          return { fileId: 'file_1', url: 'https://upload', method: 'POST', contentType: 'image/png; disposabl-upload=x' }
        }
        if (fn === fakeComponent.lib.getFile) return 'https://cdn.example/attached-url'
        if (fn === fakeComponent.lib.deleteFiles) {
          return (args as { fileIds: string[] }).fileIds[0] === 'file_1' ? 1 : 0
        }
        return null
      },
    }
    return { ctx, queryCalls, mutationCalls }
  }

  test('getFile uses lean getFileUrl query when storageId is omitted and mutation when storageId is provided', async () => {
    const { ctx, queryCalls, mutationCalls } = createAuthWrapperCtx('user_42')

    const fastUrl = await (api.getFile as any)._handler(ctx, { fileId: 'file_1' })
    expect(fastUrl).toBe('https://cdn.example/fast-url')
    expect(queryCalls).toEqual([{ fn: fakeComponent.lib.getFileUrl, args: { fileId: 'file_1', userId: 'user_42' } }])
    expect(mutationCalls).toEqual([])

    const attachedUrl = await (api.getFile as any)._handler(ctx, { fileId: 'file_1', storageId: 'blob_9' })
    expect(attachedUrl).toBe('https://cdn.example/attached-url')
    expect(mutationCalls).toEqual([
      { fn: fakeComponent.lib.getFile, args: { fileId: 'file_1', storageId: 'blob_9', userId: 'user_42' } },
    ])
  })

  test('generateUploadUrl, fileInfo, and deleteFile forward authenticated userId and enforce auth', async () => {
    const { ctx, queryCalls, mutationCalls } = createAuthWrapperCtx('user_42')

    const upload = await (api.generateUploadUrl as any)._handler(ctx, { contentType: 'image/png' })
    expect(upload.fileId).toBe('file_1')
    expect(mutationCalls[0]).toEqual({
      fn: fakeComponent.lib.generateUploadUrl,
      args: { contentType: 'image/png', userId: 'user_42' },
    })

    const info = await (api.fileInfo as any)._handler(ctx, { fileId: 'file_1' })
    expect(info).toEqual({ url: 'https://cdn.example/fast-url', contentType: 'image/png', size: 1234 })
    expect(queryCalls[0]).toEqual({
      fn: fakeComponent.lib.fileInfo,
      args: { fileId: 'file_1', userId: 'user_42' },
    })

    expect(await (api.deleteFile as any)._handler(ctx, { fileId: 'file_1' })).toBe(true)
    expect(await (api.deleteFile as any)._handler(ctx, { fileId: 'missing' })).toBe(false)

    const unauth = createAuthWrapperCtx(null)
    await expect((api.fileInfo as any)._handler(unauth.ctx, { fileId: 'file_1' })).rejects.toThrow('Sign in required')
    await expect((api.deleteFile as any)._handler(unauth.ctx, { fileId: 'file_1' })).rejects.toThrow('Sign in required')
  })
})
