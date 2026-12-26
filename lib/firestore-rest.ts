import firebaseConfig from '../firebase-applet-config.json';
import { fetchWithResilience } from './enterprise-resilience';
import type { PaymentLifecycleStatus, PaymentTransactionRecord } from './types';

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

export function parsePaymentTxDoc(doc: FirestoreDocResponse): PaymentTransactionRecord | null {
  const f = doc.fields;
  if (!f) return null;
  const orderId = readStr(f.orderId);
  if (!orderId) return null;
  return {
    orderId,
    idempotencyKey: readStr(f.idempotencyKey),
    userId: readStr(f.userId),
    ...(readStr(f.userEmail) ? { userEmail: readStr(f.userEmail) } : {}),
    ...(readStr(f.displayName) ? { displayName: readStr(f.displayName) } : {}),
    drawId: readStr(f.drawId),
    drawName: readStr(f.drawName),
    quantity: Math.max(1, Math.floor(readNum(f.quantity) || 1)),
    unitPrice: readNum(f.unitPrice),
    amount: readNum(f.amount),
    currency: readStr(f.currency) || 'INR',
    status: (readStr(f.status) || 'PAYMENT_PENDING') as PaymentLifecycleStatus,
    gateway: (readStr(f.gateway) || 'YOUPI_PG') as 'YOUPI_PG' | 'FREE',
    ...(readStr(f.paymentMethod) ? { paymentMethod: readStr(f.paymentMethod) } : {}),
    ...(readStr(f.youpiPaymentId) ? { youpiPaymentId: readStr(f.youpiPaymentId) } : {}),
    ...(readStr(f.utrNumber) ? { utrNumber: readStr(f.utrNumber) } : {}),
    ...(readStr(f.upiApp) ? { upiApp: readStr(f.upiApp) } : {}),
    ...(readStr(f.checkoutUrl) ? { checkoutUrl: readStr(f.checkoutUrl) } : {}),
    ticketsIssued: readBool(f.ticketsIssued),
    issuedTicketIds: readStrArray(f.issuedTicketIds),
    ...(readStr(f.failureReason) ? { failureReason: readStr(f.failureReason) } : {}),
    ...(readStr(f.refundId) ? { refundId: readStr(f.refundId) } : {}),
    ...(f.refundAmount ? { refundAmount: readNum(f.refundAmount) } : {}),
    ...(readStr(f.refundReason) ? { refundReason: readStr(f.refundReason) } : {}),
    ...(readStr(f.refundStatus)
      ? { refundStatus: readStr(f.refundStatus) as PaymentTransactionRecord['refundStatus'] }
      : {}),
    reconcileAttempts: readNum(f.reconcileAttempts),
    escalatedToAdmin: readBool(f.escalatedToAdmin),
    createdAt: f.createdAt?.timestampValue || doc.createTime,
    updatedAt: f.updatedAt?.timestampValue || doc.updateTime,
  };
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

export async function createPaymentTransactionDoc(
  bearerToken: string,
  tx: Omit<PaymentTransactionRecord, 'createdAt' | 'updatedAt'>,
): Promise<boolean> {
  const fields: Record<string, FirestoreValue> = {
    orderId: { stringValue: tx.orderId.slice(0, 128) },
    idempotencyKey: { stringValue: tx.idempotencyKey.slice(0, 128) },
    userId: { stringValue: tx.userId.slice(0, 128) },
    drawId: { stringValue: tx.drawId.slice(0, 128) },
    drawName: { stringValue: tx.drawName.slice(0, 140) },
    quantity: { integerValue: String(Math.max(1, Math.min(10, Math.floor(tx.quantity)))) },
    unitPrice: { doubleValue: tx.unitPrice },
    amount: { doubleValue: tx.amount },
    currency: { stringValue: tx.currency.slice(0, 10) },
    status: { stringValue: tx.status },
    gateway: { stringValue: tx.gateway },
    ticketsIssued: { booleanValue: false },
    refundStatus: { stringValue: 'NONE' },
    reconcileAttempts: { integerValue: '0' },
    escalatedToAdmin: { booleanValue: false },
  };
  if (tx.userEmail) fields.userEmail = { stringValue: tx.userEmail.slice(0, 200) };
  if (tx.displayName) fields.displayName = { stringValue: tx.displayName.slice(0, 80) };
  if (tx.paymentMethod) fields.paymentMethod = { stringValue: tx.paymentMethod.slice(0, 40) };
  if (tx.youpiPaymentId) fields.youpiPaymentId = { stringValue: tx.youpiPaymentId.slice(0, 80) };
  if (tx.utrNumber) fields.utrNumber = { stringValue: tx.utrNumber.slice(0, 40) };
  if (tx.upiApp) fields.upiApp = { stringValue: tx.upiApp.slice(0, 40) };
  if (tx.checkoutUrl) fields.checkoutUrl = { stringValue: tx.checkoutUrl.slice(0, 500) };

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
        writes: [
          {
            currentDocument: { exists: false },
            update: {
              name: getDocResourceName('paymentTransactions', tx.orderId),
              fields,
            },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        ],
      }),
    },
    { timeoutMs: 6000, idempotent: false },
  );

  return res.ok;
}

export async function updatePaymentTransactionDoc(
  bearerToken: string,
  orderId: string,
  fieldsPatch: Record<string, FirestoreValue>,
  setLastReconciled = false,
): Promise<{ ok: boolean; status: number; errorText?: string }> {
  const fieldPaths = [...Object.keys(fieldsPatch)];
  const updateTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
  ];
  if (setLastReconciled) {
    updateTransforms.push({ fieldPath: 'lastReconciledAt', setToServerValue: 'REQUEST_TIME' });
  }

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
        writes: [
          {
            currentDocument: { exists: true },
            update: {
              name: getDocResourceName('paymentTransactions', orderId),
              fields: fieldsPatch,
            },
            updateMask: { fieldPaths },
            updateTransforms,
          },
        ],
      }),
    },
    { timeoutMs: 6000, idempotent: false },
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return { ok: false, status: res.status, errorText: errText };
  }
  return { ok: true, status: res.status };
}

export async function getPaymentTransactionDoc(
  bearerToken: string,
  orderId: string,
): Promise<PaymentTransactionRecord | null> {
  const res = await fetchWithResilience(
    'firestore',
    getFirestoreDocUrl('paymentTransactions', orderId),
    { headers: { Authorization: `Bearer ${bearerToken}` } },
    { timeoutMs: 5000, maxRetries: 1, idempotent: true },
  );
  if (!res.ok) return null;
  const json = (await res.json()) as FirestoreDocResponse;
  return parsePaymentTxDoc(json);
}

export async function queryUserPaymentTransactionsRest(
  bearerToken: string,
  uid: string,
): Promise<PaymentTransactionRecord[]> {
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
              field: { fieldPath: 'userId' },
              op: 'EQUAL',
              value: { stringValue: uid },
            },
          },
          limit: 50,
        },
      }),
    },
    { timeoutMs: 6000, maxRetries: 1, idempotent: true },
  );

  if (!res.ok) return [];
  const rows = (await res.json()) as Array<{ document?: FirestoreDocResponse }>;
  return rows
    .map((r) => (r.document ? parsePaymentTxDoc(r.document) : null))
    .filter((x): x is PaymentTransactionRecord => Boolean(x));
}

export async function queryAllPendingTransactionsRest(
  bearerToken: string,
): Promise<PaymentTransactionRecord[]> {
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
          limit: 200,
        },
      }),
    },
    { timeoutMs: 7000, maxRetries: 1, idempotent: true },
  );

  if (!res.ok) return [];
  const rows = (await res.json()) as Array<{ document?: FirestoreDocResponse }>;
  return rows
    .map((r) => (r.document ? parsePaymentTxDoc(r.document) : null))
    .filter((x): x is PaymentTransactionRecord => Boolean(x));
}

export async function fetchWebsiteSettingsRest(): Promise<{
  youpiPayeeVpa?: string;
  youpiPayeeName?: string;
}> {
  try {
    const res = await fetchWithResilience(
      'firestore',
      getFirestoreDocUrl('websiteSettings', 'main'),
      {},
      { timeoutMs: 3500, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) return {};
    const doc = (await res.json()) as FirestoreDocResponse;
    const f = doc.fields;
    if (!f) return {};
    const youpiPayeeVpa = readStr(f.youpiPayeeVpa);
    const youpiPayeeName = readStr(f.youpiPayeeName);
    return {
      ...(youpiPayeeVpa ? { youpiPayeeVpa } : {}),
      ...(youpiPayeeName ? { youpiPayeeName } : {}),
    };
  } catch {
    return {};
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
