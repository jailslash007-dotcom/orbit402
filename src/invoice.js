// Pure invoice + payment-validation logic for Orbit402.
// No network access in this module: the gateway fetches the transaction and
// its operations from Horizon and hands the records to validatePayment(),
// which makes every rejection rule unit-testable offline.
import { createHash, randomUUID } from 'node:crypto';

/** SHA-256 of the invoice id, as lowercase hex. Used as the Stellar memo hash. */
export function memoHashHex(invoiceId) {
  return createHash('sha256').update(invoiceId, 'utf8').digest('hex');
}

/**
 * Create an invoice for one paid API call.
 * The invoice id itself never goes on-chain; only its SHA-256 (memo hash) does,
 * so an observer cannot enumerate or guess open invoices from the ledger.
 */
export function createInvoice({ payTo, assetCode, assetIssuer, amount, ttlSeconds = 300, now = Date.now() }) {
  const id = randomUUID();
  return {
    id,
    payTo,
    assetCode,
    assetIssuer,
    amount: String(amount),
    memoHash: memoHashHex(id),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlSeconds * 1000).toISOString(),
    status: 'open', // open -> paid
  };
}

/** Parse a Stellar decimal amount string into integer stroops (BigInt). */
export function toStroops(amount) {
  const [whole, frac = ''] = String(amount).split('.');
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(frac) || frac.length > 7) {
    throw new Error(`invalid Stellar amount: ${amount}`);
  }
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0') || '0');
}

/**
 * Validate a Horizon transaction record + its operation records against an invoice.
 *
 * Accepts exactly one shape of payment:
 *   - transaction succeeded on-chain
 *   - memo type "hash" equal to SHA-256(invoice id)   -> binds payment to this invoice
 *   - one path_payment_strict_receive (or plain payment) operation that
 *       pays `invoice.payTo`, in the invoiced asset, at least the invoiced amount
 *   - transaction created before the invoice expired
 *   - transaction hash never used before              -> replay protection
 *
 * Returns { ok: true, payer, amount } or { ok: false, reason }.
 */
export function validatePayment({ tx, operations, invoice, usedTxHashes }) {
  if (!tx || tx.successful !== true) return { ok: false, reason: 'transaction_not_successful' };
  if (usedTxHashes.has(tx.hash)) return { ok: false, reason: 'replay_tx_already_used' };
  if (invoice.status !== 'open') return { ok: false, reason: 'invoice_not_open' };

  if (tx.memo_type !== 'hash' || !tx.memo) return { ok: false, reason: 'missing_memo_hash' };
  const onChainMemo = Buffer.from(tx.memo, 'base64').toString('hex');
  if (onChainMemo !== invoice.memoHash) return { ok: false, reason: 'memo_mismatch' };

  if (Date.parse(tx.created_at) > Date.parse(invoice.expiresAt)) {
    return { ok: false, reason: 'paid_after_invoice_expiry' };
  }

  const required = toStroops(invoice.amount);
  const op = (operations ?? []).find(
    (o) =>
      (o.type === 'path_payment_strict_receive' || o.type === 'payment') &&
      o.to === invoice.payTo &&
      o.asset_code === invoice.assetCode &&
      o.asset_issuer === invoice.assetIssuer &&
      toStroops(o.amount) >= required,
  );
  if (!op) return { ok: false, reason: 'no_matching_payment_operation' };

  return { ok: true, payer: op.from ?? op.source_account, amount: op.amount, opType: op.type };
}
