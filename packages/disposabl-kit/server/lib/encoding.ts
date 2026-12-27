export const enc = new TextEncoder();
export const dec = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const toBase64Url = (bytes: Uint8Array): string =>
  toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export function decodeBase64(input: string): Uint8Array<ArrayBuffer> {
  const bin = atob(input);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function decodeBase64Url(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    return decodeBase64(
      input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4),
    );
  } catch {
    return null;
  }
}

export const decodeBase64Utf8 = (input: string, fatal = false): string =>
  (fatal ? new TextDecoder("utf-8", { fatal: true }) : dec).decode(decodeBase64(input));
export const normalizePem = (raw: string): string =>
  (raw.includes("\\n") ? raw.replaceAll("\\n", "\n") : raw).trim();
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Bytes(
  input: string | Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", typeof input === "string" ? enc.encode(input) : input),
  );
}
export const sha256Base64Url = async (input: string): Promise<string> =>
  toBase64Url(await sha256Bytes(input));
export const sha256Base64 = async (input: string): Promise<string> =>
  toBase64(await sha256Bytes(input));
export const sha256Hex = async (input: string, bytes?: number): Promise<string> => {
  const digest = await sha256Bytes(input);
  return toHex(bytes === undefined ? digest : digest.subarray(0, bytes));
};

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a),
    bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}
