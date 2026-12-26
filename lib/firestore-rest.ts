import firebaseConfig from '../firebase-applet-config.json';
import { fetchWithResilience } from './enterprise-resilience';

export interface FirestoreValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  nullValue?: null;
  arrayValue?: { values?: FirestoreValue[] };
}

export interface FirestoreDocResponse {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export function getProjectDbBaseUrl(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents`;
}

export function getDocResourceName(collection: string, docId: string): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `projects/${projectId}/databases/${databaseId}/documents/${collection}/${docId}`;
}

export function getFirestoreDocUrl(collection: string, docId: string): string {
  return `${getProjectDbBaseUrl()}/${collection}/${encodeURIComponent(docId)}`;
}

export function readStr(field?: FirestoreValue): string {
  return typeof field?.stringValue === 'string' ? field.stringValue : '';
}

export function readNum(field?: FirestoreValue): number {
  if (!field) return 0;
  if (typeof field.doubleValue === 'number') return field.doubleValue;
  if (typeof field.integerValue === 'string') return Number(field.integerValue) || 0;
  return 0;
}

export function readBool(field?: FirestoreValue): boolean {
  return field?.booleanValue === true;
}

export function readStrArray(field?: FirestoreValue): string[] {
  const vals = field?.arrayValue?.values;
  if (!Array.isArray(vals)) return [];
  return vals.map((v) => readStr(v)).filter(Boolean);
}

export function toFirestoreValue(val: unknown): FirestoreValue | undefined {
  if (val === undefined) return undefined;
  if (val === null) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    const values = val
      .map((item) => toFirestoreValue(item))
      .filter((v): v is FirestoreValue => Boolean(v));
    return { arrayValue: { values } };
  }
  return undefined;
}

export async function getFirestoreDocWithToken(
  collection: string,
  docId: string,
  bearerToken?: string,
): Promise<FirestoreDocResponse | null> {
  try {
    const headers: Record<string, string> = {};
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }
    const res = await fetchWithResilience(
      'firestore',
      getFirestoreDocUrl(collection, docId),
      { headers },
      { timeoutMs: 5000, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) return null;
    return (await res.json()) as FirestoreDocResponse;
  } catch {
    return null;
  }
}

export async function writeFirestoreDocWithToken(
  collection: string,
  docId: string,
  data: Record<string, unknown>,
  bearerToken: string,
  options: { mode: 'create' | 'merge'; timestamps?: string[] } = { mode: 'merge' },
): Promise<{ ok: boolean; status: number; error?: string }> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(data)) {
    const encoded = toFirestoreValue(v);
    if (encoded) fields[k] = encoded;
  }

  const tsFields = options.timestamps || [];
  const nowTs = new Date().toISOString();
  for (const tsKey of tsFields) {
    fields[tsKey] = { timestampValue: nowTs };
  }

  const fieldKeys = Object.keys(fields);
  const url =
    options.mode === 'create'
      ? `${getProjectDbBaseUrl()}/${collection}?documentId=${encodeURIComponent(docId)}`
      : `${getFirestoreDocUrl(collection, docId)}?${fieldKeys
          .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
          .join('&')}`;

  try {
    const res = await fetchWithResilience(
      'firestore',
      url,
      {
        method: options.mode === 'create' ? 'POST' : 'PATCH',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields }),
      },
      { timeoutMs: 6000, maxRetries: options.mode === 'merge' ? 1 : 0, idempotent: options.mode === 'merge' },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: txt.slice(0, 300) };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err instanceof Error ? err.message : 'Firestore write failed',
    };
  }
}

export async function queryPaymentTxByUtr(
  utrNumber: string,
  bearerToken: string,
): Promise<string[]> {
  try {
    const res = await fetchWithResilience(
      'firestore',
      `${getProjectDbBaseUrl()}:runQuery`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'paymentTransactions' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'utrNumber' },
                op: 'EQUAL',
                value: { stringValue: utrNumber },
              },
            },
            limit: 5,
          },
        }),
      },
      { timeoutMs: 5000, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{ document?: FirestoreDocResponse }>;
    const ids: string[] = [];
    for (const row of rows) {
      const docName = row.document?.name;
      if (docName) {
        const parts = docName.split('/');
        const id = parts[parts.length - 1];
        if (id) ids.push(id);
      }
    }
    return ids;
  } catch {
    return [];
  }
}

export async function isVerifiedAdminFromToken(
  uid: string,
  email: string,
  bearerToken: string,
): Promise<boolean> {
  if (email.toLowerCase() === 'mandeepkumar63558@gmail.com') {
    return true;
  }
  try {
    const res = await fetchWithResilience(
      'firestore',
      getFirestoreDocUrl('admins', uid),
      { headers: { Authorization: `Bearer ${bearerToken}` } },
      { timeoutMs: 5000, maxRetries: 1, idempotent: true },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function checkFirestoreHealth(): Promise<{ ok: boolean; latencyMs: number }> {
  const start = performance.now();
  try {
    const res = await fetchWithResilience(
      'firestore',
      getFirestoreDocUrl('test', 'connection'),
      {},
      { timeoutMs: 3500, maxRetries: 0, idempotent: true },
    );
    const latencyMs = Math.round((performance.now() - start) * 10) / 10;
    return { ok: res.ok || res.status === 404, latencyMs };
  } catch {
    return { ok: false, latencyMs: Math.round((performance.now() - start) * 10) / 10 };
  }
}
