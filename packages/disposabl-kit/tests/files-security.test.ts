import { describe, expect, test } from "bun:test";
import { sweepBlobs } from "../server/files/crons";
import { deleteFiles, generateUploadUrl, getFile, readUploadKey } from "../server/files/lib";
import { fileApi } from "../server/lib/files";

type FileDoc = {
  _id: string;
  _creationTime: number;
  userId: string;
  contentType?: string;
  disposition?: string;
  uploadKey?: string;
  storageId?: string;
  state: "pending" | "ready" | "deleting";
  cleanupAt?: number;
};

type StorageDoc = { _id: string; _creationTime: number; contentType?: string; size: number };

function createMockCtx(opts?: {
  files?: FileDoc[];
  storageDocs?: StorageDoc[];
  storageUrls?: Record<string, string>;
}) {
  let nextId = 1;
  const files = new Map<string, FileDoc>((opts?.files ?? []).map((d) => [d._id, { ...d }]));
  const storageDocs = new Map<string, StorageDoc>(
    (opts?.storageDocs ?? []).map((d) => [d._id, { ...d }]),
  );
  const storageUrls = new Map<string, string>(Object.entries(opts?.storageUrls ?? {}));
  let scanDoc: { _id: string; scannedBefore: number } | null = null;
  const deletedStorage: string[] = [];

  const paginateList = <T>(arr: T[], numItems: number, cursor: string | null) => {
    const start = cursor ? Number(cursor) : 0;
    const page = arr.slice(start, start + numItems);
    const next = start + page.length;
    return { page, isDone: next >= arr.length, continueCursor: String(next) };
  };

  const query = <T extends Record<string, any>>(items: () => T[], builder?: (q: any) => any) => {
    const filters: Array<(doc: T) => boolean> = [];
    if (builder) {
      const q = {
        eq: (k: string, v: unknown) => (filters.push((d) => d[k] === v), q),
        gt: (k: string, v: number) => (filters.push((d) => d[k] > v), q),
        gte: (k: string, v: number) => (filters.push((d) => d[k] >= v), q),
        lt: (k: string, v: number) => (filters.push((d) => d[k] < v), q),
        lte: (k: string, v: number) => (filters.push((d) => d[k] <= v), q),
      };
      builder(q);
    }
    const matching = () => items().filter((d) => filters.every((f) => f(d)));
    return {
      first: async () => matching()[0] ?? null,
      take: async (n: number) => matching().slice(0, n),
      paginate: async ({ numItems, cursor }: { numItems: number; cursor: string | null }) =>
        paginateList(matching(), numItems, cursor),
    };
  };

  const ctx: any = {
    db: {
      normalizeId: (t: string, id: string) => (t === "files" && files.has(id) ? id : null),
      get: async (t: string, id: string) => (t === "files" ? (files.get(id) ?? null) : null),
      insert: async (t: string, value: any) => {
        if (t === "storageScan") {
          scanDoc = { _id: "scan_1", ...value };
          return "scan_1";
        }
        const id = `file_${nextId++}`;
        files.set(id, { _id: id, _creationTime: Date.now(), ...value });
        return id;
      },
      patch: async (t: string, id: string, patch: Record<string, unknown>) => {
        if (t === "storageScan" && scanDoc) {
          scanDoc = { ...scanDoc, ...patch } as any;
          return;
        }
        const doc = files.get(id);
        if (!doc) throw new Error(`Missing ${id}`);
        const next: Record<string, unknown> = { ...doc };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete next[k];
          else next[k] = v;
        }
        files.set(id, next as FileDoc);
      },
      delete: async (t: string, id: string) => {
        if (t === "files") files.delete(id);
      },
      query: (t: string) =>
        t === "storageScan"
          ? { first: async () => scanDoc }
          : { withIndex: (_n: string, b: (q: any) => any) => query(() => [...files.values()], b) },
      system: {
        normalizeId: (t: string, id: string) =>
          t === "_storage" && storageDocs.has(id) ? id : null,
        get: async (_t: string, id: string) => storageDocs.get(id) ?? null,
        query: () => ({
          withIndex: (_n: string, b: (q: any) => any) => query(() => [...storageDocs.values()], b),
        }),
      },
    },
    storage: {
      generateUploadUrl: async () => "https://convex.upload/post",
      getUrl: async (id: string) => storageUrls.get(id) ?? null,
      delete: async (id: string) => {
        deletedStorage.push(id);
        storageDocs.delete(id);
      },
    },
    scheduler: { runAfter: async () => "sched_1" },
  };
  return { ctx, files, deletedStorage };
}

describe("files security invariants", () => {
  test("normalizes contentType and blocks disposition header injection", async () => {
    const { ctx, files } = createMockCtx();
    const res = await (generateUploadUrl as any)._handler(ctx, {
      userId: "u1",
      contentType: " Image/PNG; charset=utf-8 ",
      disposition: ' attachment; filename="a.png" ',
    });
    expect(res.contentType.startsWith("image/png; disposabl-upload=")).toBe(true);
    expect(readUploadKey(res.contentType)).toBe(files.get(res.fileId)?.uploadKey);
    expect(files.get(res.fileId)?.disposition).toBe('attachment; filename="a.png"');

    await expect(
      (generateUploadUrl as any)._handler(ctx, {
        userId: "u1",
        disposition: "inline\r\nX-Evil: 1",
      }),
    ).rejects.toThrow("Invalid content disposition");
    await expect(
      (generateUploadUrl as any)._handler(ctx, { userId: "u1", contentType: "invalid" }),
    ).rejects.toThrow("Invalid content type");
  });

  test("rejects mismatched upload key, enforces auth on delete, and sweeps orphan blobs", async () => {
    const { ctx, files, deletedStorage } = createMockCtx({
      files: [
        { _id: "f1", _creationTime: 1000, userId: "u1", uploadKey: "good_key", state: "pending" },
      ],
      storageDocs: [
        {
          _id: "b_bad",
          _creationTime: 1000,
          contentType: "image/png; disposabl-upload=wrong_key",
          size: 10,
        },
        { _id: "b_orphan", _creationTime: 1000, contentType: "text/plain", size: 5 },
      ],
      storageUrls: { b_bad: "https://storage/bad" },
    });

    await expect(
      (getFile as any)._handler(ctx, { userId: "u1", fileId: "f1", storageId: "b_bad" }),
    ).rejects.toThrow();

    const api = fileApi({ lib: { deleteFiles: "lib:deleteFiles" } } as any);
    await expect(
      (api.deleteFile as any)._handler(
        { ...ctx, auth: { getUserIdentity: async () => null } },
        { fileId: "f1" },
      ),
    ).rejects.toThrow("Sign in required");

    await (deleteFiles as any)._handler(ctx, { userId: "u1", fileIds: ["f1"] });
    expect(files.has("f1")).toBe(false);

    await (sweepBlobs as any)._handler(ctx, {});
    expect(deletedStorage).toContain("b_orphan");
  });
});
