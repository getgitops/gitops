import { gunzip, gzip } from 'node:zlib';
import { promisify } from 'node:util';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export const RESULT_ENCODING = 'gzip-base64';

export type EncodedResult = {
  encoding: typeof RESULT_ENCODING;
  data: string;
  rawBytes: number;
};

/**
 * The result as compact JSON, gzip-compressed (off the event loop) and base64-encoded: GitDB rows
 * are JSON, so the bytes travel as text. Scanner output compresses about 8:1.
 */
export async function encodeResult(result: unknown): Promise<EncodedResult> {
  const json = Buffer.from(JSON.stringify(result), 'utf8');
  const compressed = await gzipAsync(json);
  return { encoding: RESULT_ENCODING, data: compressed.toString('base64'), rawBytes: json.length };
}

export async function decodeResult(row: { encoding: unknown; data: unknown }): Promise<unknown> {
  if (row.encoding !== RESULT_ENCODING || typeof row.data !== 'string') {
    throw new Error(`Unsupported analysis result encoding: ${String(row.encoding)}`);
  }
  const json = await gunzipAsync(Buffer.from(row.data, 'base64'));
  return JSON.parse(json.toString('utf8'));
}
