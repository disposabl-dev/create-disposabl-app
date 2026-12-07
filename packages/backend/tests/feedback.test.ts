import { expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { blurPngBoxes, DEFAULT_FEEDBACK_MODEL, scrubSecrets } from "../../disposabl-kit/server/feedbackNode";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function makePng(w: number, h: number): Buffer {
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) {
      c ^= b[i];
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (t: string, d: Buffer) => {
    const l = Buffer.alloc(4), x = Buffer.alloc(4), tb = Buffer.from(t, "ascii");
    l.writeUInt32BE(d.length, 0);
    x.writeUInt32BE(crc(Buffer.concat([tb, d])), 0);
    return Buffer.concat([l, tb, d, x]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * (w * 4 + 1) + 1 + x * 4;
    raw[i] = (x + y) % 2 ? 255 : 0; raw[i + 1] = 80; raw[i + 2] = 40; raw[i + 3] = 255;
  }
  return Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), chunk("tEXt", Buffer.from("Author\0Secret")), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("feedback uses Haiku 5.5, scrubs secrets, and blurs PNG PII boxes while stripping metadata", () => {
  expect(DEFAULT_FEEDBACK_MODEL).toBe("anthropic/claude-haiku-5.5");
  const scrubbed = scrubSecrets("Bearer secret_token_12345 dsp_feedback_0123456789abcdef /Users/alice/a.ts?token=xyz");
  expect(scrubbed).not.toContain("secret_token_12345");
  expect(scrubbed).not.toContain("dsp_feedback_0123456789");
  expect(scrubbed).not.toContain("/Users/alice/");
  expect(scrubbed).not.toContain("token=xyz");

  const png = makePng(32, 32);
  const out = blurPngBoxes(png, [{ x: 100, y: 100, width: 400, height: 300 }]);
  expect(out.redacted).toBe(true);
  expect(out.buffer.subarray(0, 8)).toEqual(PNG_SIG);
  expect(out.buffer.includes(Buffer.from("Secret"))).toBe(false);
  expect(out.buffer.equals(png)).toBe(false);

  const fallback = blurPngBoxes(Buffer.from("not-a-png"), [{ x: 0, y: 0, width: 100, height: 100 }]);
  expect(fallback.redacted).toBe(false);
});
