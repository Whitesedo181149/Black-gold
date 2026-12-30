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

export async function getFirestoreDocDetailedWithToken(
  collection: string,
  docId: string,
  bearerToken?: string,
): Promise<{
  ok: boolean;
  status: number;
  doc: FirestoreDocResponse | null;
  error?: string;
}> {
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
    if (res.status === 404) {
      return { ok: true, status: 404, doc: null };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, status: res.status, doc: null, error: txt.slice(0, 400) };
    }
    const doc = (await res.json()) as FirestoreDocResponse;
    return { ok: true, status: res.status, doc };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      doc: null,
      error: err instanceof Error ? err.message : 'Firestore read failed',
    };
  }
}

export async function getFirestoreDocWithToken(
  collection: string,
  docId: string,
  bearerToken?: string,
): Promise<FirestoreDocResponse | null> {
  const res = await getFirestoreDocDetailedWithToken(collection, docId, bearerToken);
  return res.doc;
}

export async function writeFirestoreDocWithToken(
  collection: string,
  docId: string,
  data: Record<string, unknown>,
  bearerToken: string,
  options: { mode: 'create' | 'merge'; timestamps?: string[] } = { mode: 'merge' },
): Promise<{ ok: boolean; status: number; error?: string }> {
  const fields: Record<string, FirestoreValue> = {};
  const tsFields = options.timestamps || [];
  const tsSet = new Set(tsFields);

  for (const [k, v] of Object.entries(data)) {
    if (tsSet.has(k)) continue;
    const encoded = toFirestoreValue(v);
    if (encoded) fields[k] = encoded;
  }

  const fieldKeys = Object.keys(fields);
  const docName = getDocResourceName(collection, docId);
  const fieldTransforms = tsFields.map((fieldPath) => ({
    fieldPath,
    setToServerValue: 'REQUEST_TIME',
  }));

  let writeOp: Record<string, unknown>;
  if (options.mode === 'create') {
    writeOp = {
      update: {
        name: docName,
        fields,
      },
      currentDocument: { exists: false },
      ...(fieldTransforms.length > 0 ? { updateTransforms: fieldTransforms } : {}),
    };
  } else if (fieldKeys.length > 0) {
    writeOp = {
      update: {
        name: docName,
        fields,
      },
      updateMask: { fieldPaths: fieldKeys },
      currentDocument: { exists: true },
      ...(fieldTransforms.length > 0 ? { updateTransforms: fieldTransforms } : {}),
    };
  } else {
    writeOp = {
      transform: {
        document: docName,
        fieldTransforms,
      },
      currentDocument: { exists: true },
    };
  }

  const url = `${getProjectDbBaseUrl()}:commit`;

  try {
    const res = await fetchWithResilience(
      'firestore',
      url,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ writes: [writeOp] }),
      },
      {
        timeoutMs: 6000,
        maxRetries: options.mode === 'merge' ? 1 : 0,
        idempotent: options.mode === 'merge',
      },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: txt.slice(0, 400) };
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
  ownerUid?: string,
): Promise<string[]> {
  try {
    const utrFilter = {
      fieldFilter: {
        field: { fieldPath: 'utrNumber' },
        op: 'EQUAL',
        value: { stringValue: utrNumber },
      },
    };
    const whereClause = ownerUid
      ? {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'userId' },
                  op: 'EQUAL',
                  value: { stringValue: ownerUid },
                },
              },
              utrFilter,
            ],
          },
        }
      : utrFilter;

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
            where: whereClause,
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

export function readTimestampIso(field?: FirestoreValue): string {
  if (typeof field?.timestampValue === 'string') return field.timestampValue;
  if (typeof field?.stringValue === 'string') return field.stringValue;
  return '';
}

export async function beginFirestoreTransaction(
  bearerToken: string,
): Promise<{ ok: boolean; transaction?: string; status: number; error?: string }> {
  try {
    const res = await fetchWithResilience(
      'firestore',
      `${getProjectDbBaseUrl()}:beginTransaction`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ options: { readWrite: {} } }),
      },
      { timeoutMs: 6000, maxRetries: 0, idempotent: false },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: txt.slice(0, 400) };
    }
    const json = (await res.json()) as { transaction?: string };
    if (!json.transaction) {
      return { ok: false, status: 500, error: 'Missing transaction token from Firestore.' };
    }
    return { ok: true, transaction: json.transaction, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err instanceof Error ? err.message : 'beginTransaction failed',
    };
  }
}

export async function rollbackFirestoreTransaction(
  transaction: string,
  bearerToken: string,
): Promise<void> {
  if (!transaction) return;
  try {
    await fetch(`${getProjectDbBaseUrl()}:rollback`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ transaction }),
    });
  } catch {
    // ignore cleanup errors
  }
}

export async function batchGetFirestoreDocs(
  docNames: string[],
  bearerToken: string,
  transaction?: string,
): Promise<{
  ok: boolean;
  docs: Map<string, FirestoreDocResponse | null>;
  status: number;
  error?: string;
}> {
  const docs = new Map<string, FirestoreDocResponse | null>();
  try {
    const res = await fetchWithResilience(
      'firestore',
      `${getProjectDbBaseUrl()}:batchGet`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documents: docNames,
          ...(transaction ? { transaction } : {}),
        }),
      },
      { timeoutMs: 6000, maxRetries: 0, idempotent: true },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, docs, status: res.status, error: txt.slice(0, 400) };
    }
    const rows = (await res.json()) as Array<{
      found?: FirestoreDocResponse;
      missing?: string;
    }>;
    for (const row of rows) {
      if (row.found?.name) {
        docs.set(row.found.name, row.found);
      } else if (row.missing) {
        docs.set(row.missing, null);
      }
    }
    return { ok: true, docs, status: res.status };
  } catch (err) {
    return {
      ok: false,
      docs,
      status: 500,
      error: err instanceof Error ? err.message : 'batchGet failed',
    };
  }
}

export interface FirestoreRestWriteOp {
  collection: string;
  docId: string;
  mode: 'create' | 'merge';
  data: Record<string, unknown>;
  timestamps?: string[];
  updateMaskFieldPaths?: string[];
  preconditionUpdateTime?: string;
}

export async function commitFirestoreBatch(
  ops: FirestoreRestWriteOp[],
  bearerToken: string,
  transaction?: string,
): Promise<{ ok: boolean; status: number; error?: string }> {
  const writes = ops.map((op) => {
    const fields: Record<string, FirestoreValue> = {};
    const tsFields = op.timestamps || [];
    const tsSet = new Set(tsFields);
    for (const [k, v] of Object.entries(op.data)) {
      if (tsSet.has(k)) continue;
      const encoded = toFirestoreValue(v);
      if (encoded) fields[k] = encoded;
    }
    const docName = getDocResourceName(op.collection, op.docId);
    const fieldTransforms = tsFields.map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    }));

    if (op.mode === 'create') {
      return {
        update: { name: docName, fields },
        currentDocument: { exists: false },
        ...(fieldTransforms.length > 0 ? { updateTransforms: fieldTransforms } : {}),
      };
    }

    const precondition = op.preconditionUpdateTime
      ? { updateTime: op.preconditionUpdateTime }
      : { exists: true };

    const maskPaths = op.updateMaskFieldPaths || Object.keys(fields);
    if (maskPaths.length > 0) {
      return {
        update: { name: docName, fields },
        updateMask: { fieldPaths: maskPaths },
        currentDocument: precondition,
        ...(fieldTransforms.length > 0 ? { updateTransforms: fieldTransforms } : {}),
      };
    }

    return {
      transform: {
        document: docName,
        fieldTransforms,
      },
      currentDocument: precondition,
    };
  });

  try {
    const res = await fetchWithResilience(
      'firestore',
      `${getProjectDbBaseUrl()}:commit`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...(transaction ? { transaction } : {}),
          writes,
        }),
      },
      { timeoutMs: 8000, maxRetries: 0, idempotent: false },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: txt.slice(0, 500) };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err instanceof Error ? err.message : 'Atomic batch commit failed',
    };
  }
}

export async function commitFirestoreTransaction(
  transaction: string,
  ops: FirestoreRestWriteOp[],
  bearerToken: string,
): Promise<{ ok: boolean; status: number; error?: string }> {
  return commitFirestoreBatch(ops, bearerToken, transaction);
}

export async function queryTicketsByOrderId(
  orderId: string,
  ownerUid: string,
  bearerToken: string,
  isAdmin = false,
): Promise<FirestoreDocResponse[]> {
  try {
    const orderFilter = {
      fieldFilter: {
        field: { fieldPath: 'paymentOrderId' },
        op: 'EQUAL',
        value: { stringValue: orderId },
      },
    };
    const whereClause = isAdmin
      ? orderFilter
      : {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'userId' },
                  op: 'EQUAL',
                  value: { stringValue: ownerUid },
                },
              },
              orderFilter,
            ],
          },
        };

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
            from: [{ collectionId: 'tickets' }],
            where: whereClause,
            limit: 15,
          },
        }),
      },
      { timeoutMs: 5000, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{ document?: FirestoreDocResponse }>;
    return rows.map((r) => r.document).filter((d): d is FirestoreDocResponse => Boolean(d?.fields));
  } catch {
    return [];
  }
}
