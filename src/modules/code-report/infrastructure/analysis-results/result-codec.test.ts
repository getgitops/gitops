import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeResult, encodeResult, RESULT_ENCODING } from './result-codec';

const big = {
  Results: Array.from({ length: 300 }, (_, index) => ({
    Target: `package-${index}.json`,
    Vulnerabilities: [
      { VulnerabilityID: `CVE-${index}`, Severity: 'HIGH', Title: 'x'.repeat(200) },
    ],
  })),
};

describe('analysis result codec', () => {
  it('round-trips a result as gzip + base64 and reports the raw size', async () => {
    const encoded = await encodeResult(big);
    expect(encoded.encoding).toBe(RESULT_ENCODING);
    expect(encoded.rawBytes).toBe(Buffer.byteLength(JSON.stringify(big)));
    // base64 text of a gzip stream, much smaller than the JSON
    expect(encoded.data).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(encoded.data, 'base64').subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
    expect(encoded.data.length).toBeLessThan(encoded.rawBytes / 5);
    expect(await decodeResult(encoded)).toEqual(big);
  });

  it('keeps arrays (Gitleaks), scalars and unicode intact', async () => {
    for (const value of [[], [{ File: 'á€🦊.ts', Match: 'x' }], 'text', 0, { a: null }]) {
      expect(await decodeResult(await encodeResult(value))).toEqual(value);
    }
  });

  it('reads what another gzip writer produced', async () => {
    const data = gzipSync(Buffer.from(JSON.stringify({ ok: true }))).toString('base64');
    expect(await decodeResult({ encoding: 'gzip-base64', data })).toEqual({ ok: true });
  });

  it('refuses an unknown encoding instead of guessing', async () => {
    await expect(decodeResult({ encoding: 'zstd', data: 'AAAA' })).rejects.toThrow(/encoding/);
    await expect(decodeResult({ encoding: 'gzip-base64', data: 42 })).rejects.toThrow();
  });
});
