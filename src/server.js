// Orbit402 gateway: an HTTP API that sells single calls for a Stellar payment.
//
// Flow (x402-style, settled natively on Stellar):
//   1. Agent  GET /api/premium                     -> 402 + invoice (pay USD asset, memo = SHA-256(invoice id))
//   2. Agent pays on Stellar (path payment: sends XLM, merchant receives the USD asset)
//   3. Agent  GET /api/premium  x-invoice-id, x-payment-tx: <hash>
//                                                  -> gateway verifies the tx on Horizon -> 200 + data
// A transaction hash can be redeemed exactly once; wrong memo / amount /
// destination / expired invoices are rejected with a machine-readable reason.
import { createServer } from 'node:http';
import { createInvoice, validatePayment } from './invoice.js';
import { horizon, explorerTx, withRetry } from './stellar.js';

export function createGateway({ merchantPublicKey, assetCode, assetIssuer, price = '1.0000000', invoiceTtlSeconds = 300 }) {
  const invoices = new Map();
  const usedTxHashes = new Set();

  const premiumPayload = (payer) => ({
    product: 'Orbit402 premium data call',
    servedAt: new Date().toISOString(),
    paidBy: payer,
    data: {
      note: 'Replace this payload with your real paid tool/API result.',
      sampleRows: [
        { route: 'XLM -> USDX', venue: 'Stellar DEX (path payment)', settlementSeconds: '~5' },
        { route: 'agent -> merchant', venue: 'Orbit402 invoice', replayProtection: 'single-use tx hash' },
      ],
    },
  });

  async function handlePremium(req, res, send) {
    const invoiceId = req.headers['x-invoice-id'];
    const txHash = req.headers['x-payment-tx'];

    if (!invoiceId || !txHash) {
      const invoice = createInvoice({
        payTo: merchantPublicKey,
        assetCode,
        assetIssuer,
        amount: price,
        ttlSeconds: invoiceTtlSeconds,
      });
      invoices.set(invoice.id, invoice);
      return send(402, {
        error: 'payment_required',
        invoice: {
          id: invoice.id,
          payTo: invoice.payTo,
          asset: `${invoice.assetCode}:${invoice.assetIssuer}`,
          amount: invoice.amount,
          memoHashHex: invoice.memoHash,
          expiresAt: invoice.expiresAt,
        },
        howToPay:
          'Send a Stellar pathPaymentStrictReceive (or payment) of `amount` of `asset` to `payTo` ' +
          'with memo type hash = memoHashHex, then retry with headers x-invoice-id and x-payment-tx.',
      });
    }

    const invoice = invoices.get(invoiceId);
    if (!invoice) return send(404, { error: 'unknown_invoice' });

    let tx, operations;
    try {
      tx = await withRetry(() => horizon.transactions().transaction(txHash).call());
      operations = (await withRetry(() => horizon.operations().forTransaction(txHash).call())).records;
    } catch {
      return send(402, { error: 'payment_not_found_on_horizon', txHash });
    }

    const verdict = validatePayment({ tx, operations, invoice, usedTxHashes });
    if (!verdict.ok) return send(402, { error: 'payment_rejected', reason: verdict.reason, txHash });

    invoice.status = 'paid';
    usedTxHashes.add(txHash);
    return send(200, {
      ...premiumPayload(verdict.payer),
      receipt: { invoiceId: invoice.id, txHash, explorer: explorerTx(txHash), amountPaid: `${verdict.amount} ${assetCode}` },
    });
  }

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body, null, 2));
    };
    try {
      if (req.url === '/health') return send(200, { ok: true, service: 'orbit402', network: 'stellar-testnet' });
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><title>Orbit402</title>
<h1>Orbit402 — pay-per-call APIs for AI agents, settled on Stellar</h1>
<p>Call <code>GET /api/premium</code> without payment and you get <b>HTTP 402</b> plus an invoice.
Pay it with a Stellar <b>path payment</b> (send XLM, the merchant receives a USD stable asset),
retry with the transaction hash, and the gateway verifies the payment on Horizon before serving data.
Merchant: <code>${merchantPublicKey}</code> · Price: <code>${price} ${assetCode}</code> per call.</p>
<p>Run the full end-to-end demo: <code>npm run demo</code></p>`);
      }
      if (req.url === '/api/premium') return await handlePremium(req, res, send);
      return send(404, { error: 'not_found', routes: ['/', '/health', '/api/premium'] });
    } catch (e) {
      return send(500, { error: 'internal', message: String(e?.message ?? e) });
    }
  });

  return { server, invoices, usedTxHashes };
}
