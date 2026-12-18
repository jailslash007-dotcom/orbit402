import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInvoice, memoHashHex, toStroops, validatePayment } from '../src/invoice.js';

const MERCHANT = 'G' + 'A'.repeat(55);
const ISSUER = 'G' + 'B'.repeat(55);
const PAYER = 'G' + 'C'.repeat(55);

function fixture() {
  const invoice = createInvoice({ payTo: MERCHANT, assetCode: 'USDX', assetIssuer: ISSUER, amount: '1.0000000' });
  const tx = {
    hash: 'abc123',
    successful: true,
    memo_type: 'hash',
    memo: Buffer.from(invoice.memoHash, 'hex').toString('base64'),
    created_at: new Date().toISOString(),
  };
  const operations = [
    {
      type: 'path_payment_strict_receive',
      from: PAYER,
      to: MERCHANT,
      asset_code: 'USDX',
      asset_issuer: ISSUER,
      amount: '1.0000000',
    },
  ];
  return { invoice, tx, operations, usedTxHashes: new Set() };
}

test('memo hash is sha256 of invoice id and invoice starts open', () => {
  const { invoice } = fixture();
  assert.equal(invoice.memoHash, memoHashHex(invoice.id));
  assert.equal(invoice.status, 'open');
});

test('toStroops parses Stellar decimals exactly', () => {
  assert.equal(toStroops('1'), 10_000_000n);
  assert.equal(toStroops('0.0000001'), 1n);
  assert.equal(toStroops('12.3456789'), 123_456_789n);
  assert.throws(() => toStroops('1.00000001'));
});

test('valid path payment is accepted', () => {
  const f = fixture();
  const v = validatePayment(f);
  assert.equal(v.ok, true);
  assert.equal(v.payer, PAYER);
});

test('replay of an already-used tx hash is rejected', () => {
  const f = fixture();
  f.usedTxHashes.add(f.tx.hash);
  assert.deepEqual(validatePayment(f), { ok: false, reason: 'replay_tx_already_used' });
});

test('wrong memo (payment for a different invoice) is rejected', () => {
  const f = fixture();
  f.tx.memo = Buffer.from(memoHashHex('some-other-invoice'), 'hex').toString('base64');
  assert.equal(validatePayment(f).reason, 'memo_mismatch');
});

test('underpayment is rejected', () => {
  const f = fixture();
  f.operations[0].amount = '0.5000000';
  assert.equal(validatePayment(f).reason, 'no_matching_payment_operation');
});

test('payment to the wrong destination is rejected', () => {
  const f = fixture();
  f.operations[0].to = PAYER;
  assert.equal(validatePayment(f).reason, 'no_matching_payment_operation');
});

test('payment created after invoice expiry is rejected', () => {
  const f = fixture();
  f.tx.created_at = new Date(Date.parse(f.invoice.expiresAt) + 1000).toISOString();
  assert.equal(validatePayment(f).reason, 'paid_after_invoice_expiry');
});

test('failed on-chain transaction is rejected', () => {
  const f = fixture();
  f.tx.successful = false;
  assert.equal(validatePayment(f).reason, 'transaction_not_successful');
});
