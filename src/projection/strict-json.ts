export const SENSITIVE_PLUGIN_STATE_KEYS = new Set([
  'apikey', 'token', 'accesstoken', 'refreshtoken', 'authtoken', 'bearertoken',
  'apitoken', 'secret', 'clientsecret', 'apisecret', 'password', 'passphrase',
  'credential', 'credentials', 'authorization', 'privatekey', 'cookie',
]);

const MAX_JSON_DEPTH = 100;

export interface StrictJsonOptions {
  readonly forbiddenNormalizedKeys?: ReadonlySet<string> | null;
  readonly validateEnvelopeJson?: boolean;
}

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateEnvelopeJsonTree(
  value: unknown,
  forbiddenNormalizedKeys: ReadonlySet<string> | null,
): void {
  const pending: unknown[] = [value];
  while (pending.length) {
    const cur = pending.pop();
    if (isPlainJsonRecord(cur)) {
      for (const [k, v] of Object.entries(cur)) {
        if (k === 'envelope_json') {
          if (typeof v !== 'string') throw new Error('malformed JSON');
          let inner: unknown;
          try {
            inner = strictParseJson(v, {
              forbiddenNormalizedKeys,
              validateEnvelopeJson: true,
            });
          } catch {
            throw new Error('malformed JSON');
          }
          if (!isPlainJsonRecord(inner)) throw new Error('malformed JSON');
        } else {
          pending.push(v);
        }
      }
    } else if (Array.isArray(cur)) {
      pending.push(...cur);
    }
  }
}

/**
 * Strict RFC 8259 JSON parser shared by restore verification and Gateway archival
 * verification: rejects non-finite constants, duplicate keys, excess nesting depth,
 * and optional credential-bearing keys / nested `envelope_json` anomalies.
 */
export function strictParseJson(
  text: string,
  options: StrictJsonOptions = {},
): unknown {
  const forbiddenNormalizedKeys = options.forbiddenNormalizedKeys === undefined
    ? SENSITIVE_PLUGIN_STATE_KEYS
    : options.forbiddenNormalizedKeys;
  const validateEnvelope = options.validateEnvelopeJson ?? true;

  let i = 0;
  const fail = (): never => { throw new Error('malformed JSON'); };
  const ws = (): void => { while (i < text.length && ' \t\n\r'.includes(text[i]!)) i += 1; };

  function expect(lit: string): void {
    if (text.slice(i, i + lit.length) !== lit) fail();
    i += lit.length;
  }

  function parseString(): string {
    if (text[i] !== '"') fail();
    i += 1;
    let out = '';
    while (i < text.length) {
      const c = text[i]!;
      if (c === '"') { i += 1; return out; }
      if (c === '\\') {
        const e = text[i + 1];
        if (e === 'u') {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) {
          out += ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' } as Record<string, string>)[e];
          i += 2;
        } else {
          fail();
        }
      } else if (c < ' ') {
        fail();
      } else {
        out += c;
        i += 1;
      }
    }
    return fail();
  }

  function parseNumber(): number {
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) return fail();
    i += m[0]!.length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) fail();
    return n;
  }

  function parseObject(depth: number): Record<string, unknown> {
    i += 1;
    const obj: Record<string, unknown> = {};
    ws();
    if (text[i] === '}') { i += 1; return obj; }
    for (;;) {
      ws();
      const key = parseString();
      if (Object.prototype.hasOwnProperty.call(obj, key)) fail();
      if (forbiddenNormalizedKeys) {
        const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (forbiddenNormalizedKeys.has(normalized)) {
          throw new Error('plugin state carries a credential-bearing field');
        }
      }
      ws();
      if (text[i] !== ':') fail();
      i += 1;
      Object.defineProperty(obj, key, {
        value: parseValue(depth + 1), enumerable: true, writable: true, configurable: true,
      });
      ws();
      if (text[i] === ',') { i += 1; continue; }
      if (text[i] === '}') { i += 1; return obj; }
      fail();
    }
  }

  function parseArray(depth: number): unknown[] {
    i += 1;
    const arr: unknown[] = [];
    ws();
    if (text[i] === ']') { i += 1; return arr; }
    for (;;) {
      arr.push(parseValue(depth + 1));
      ws();
      if (text[i] === ',') { i += 1; continue; }
      if (text[i] === ']') { i += 1; return arr; }
      fail();
    }
  }

  function parseValue(depth: number): unknown {
    if (depth > MAX_JSON_DEPTH) fail();
    ws();
    const c = text[i];
    if (c === '{') return parseObject(depth);
    if (c === '[') return parseArray(depth);
    if (c === '"') return parseString();
    if (c === 't') { expect('true'); return true; }
    if (c === 'f') { expect('false'); return false; }
    if (c === 'n') { expect('null'); return null; }
    return parseNumber();
  }

  const value = parseValue(0);
  ws();
  if (i !== text.length) fail();
  if (validateEnvelope) {
    validateEnvelopeJsonTree(value, forbiddenNormalizedKeys);
  }
  return value;
}
