# Orbit402 — Pay-Per-Call APIs for AI Agents, Settled on Stellar

**Problem.** AI agents increasingly need to buy single API calls, data lookups, and tool
invocations — but they can't fill in a checkout form, hold a credit card, or sign up for a
monthly subscription. API providers, meanwhile, don't want to invoice $0.001 at a time or
trust an anonymous caller to pay later. The emerging answer is HTTP 402 ("Payment Required")
machine payments (x402 / MPP-style flows). Orbit402 implements that flow **natively on
Stellar**, using the network features that make it uniquely suited to it:

- **Path payments** — the agent pays with whatever it holds (XLM); the merchant receives
  exactly the invoiced amount in a USD stable asset. Conversion happens atomically on the
  Stellar DEX inside the same transaction. No swaps, no bridges, no price guessing for
  either side.
- **Sponsored reserves (CAP-33)** — merchant and agent accounts are onboarded with **0 XLM**:
  a sponsor pays their base reserves and the merchant's stable-asset trustline reserve.
  A brand-new agent can spend every stroop it receives; nothing is locked up as reserve.
- **Memo-hash invoices** — each invoice is bound to its payment by a SHA-256 memo hash, so
  payments are unambiguous on-chain without leaking enumerable invoice ids.
- **Horizon verification with replay protection** — the gateway independently verifies the
  transaction (destination, asset, amount, memo, expiry) and redeems each tx hash exactly once.

## How it works

```
Agent                                   Orbit402 gateway                 Stellar testnet
  │  GET /api/premium                          │                               │
  │ ─────────────────────────────────────────► │                               │
  │  402 + invoice {payTo, asset, amount,      │                               │
  │       memoHash = SHA-256(invoiceId)}       │                               │
  │ ◄───────────────────────────────────────── │                               │
  │  pathPaymentStrictReceive: send XLM,       │                               │
  │  merchant receives exactly 1.0000000 USDX, │                               │
  │  memo = memoHash                           │                               │
  │ ─────────────────────────────────────────────────────────────────────────► │
  │  GET /api/premium                          │  fetch tx + operations        │
  │  x-invoice-id, x-payment-tx: <hash>        │ ────────────────────────────► │
  │ ─────────────────────────────────────────► │  validate: memo, amount,      │
  │  200 + data + receipt                      │  destination, expiry, replay  │
  │ ◄───────────────────────────────────────── │                               │
```

## Run the demo (2 minutes, testnet only, no funds needed)

Requires Node.js ≥ 20.

```bash
npm install
npm test        # 9 unit tests for invoice/payment validation (offline)
npm run demo    # full end-to-end run against Stellar testnet
```

`npm run demo` creates fresh testnet accounts, funds them with Friendbot, onboards the
merchant and agent with sponsored reserves, issues a test USD asset (`USDX`), posts a DEX
offer for the XLM→USDX path, starts the gateway, then plays the agent: it gets a 402,
pays by path payment, retries with the tx hash, receives the data, and finally shows a
replay attempt being rejected. Every step prints its transaction hash and a
stellar.expert testnet link; a machine-readable summary is written to `demo-output.json`.
(Testnet secrets for the demo accounts are kept in `.local/` — gitignored, mode 600.)

To run the gateway standalone against your own merchant account:

```bash
MERCHANT_PUBLIC_KEY=G... ASSET_CODE=USDX ASSET_ISSUER=G... PRICE=1 npm start
```

## Verified testnet run (2026-12-18)

Full evidence in [`demo-output.json`](./demo-output.json). Highlights:

| Step | Transaction |
|---|---|
| Merchant account, reserve sponsored (starts at 0 XLM) | [`4f664d24…`](https://stellar.expert/explorer/testnet/tx/4f664d240ee36b2667f2decbaf61ada04d670fe786a486b200cf1de9087467fc) |
| Agent account, reserve sponsored (starts at 0 XLM) | [`d9eef77d…`](https://stellar.expert/explorer/testnet/tx/d9eef77d1de028cc979fb78659d7be2cc29b62a850f618f84ab40fc1146ff26f) |
| Merchant USDX trustline, reserve sponsored | [`ba2d450f…`](https://stellar.expert/explorer/testnet/tx/ba2d450fa1834d63bbf13df39b3b7dca36576a5a72475f71c69a83d61e0e3c01) |
| DEX offer (sell USDX @ 8 XLM) creating the conversion path | [`75275e71…`](https://stellar.expert/explorer/testnet/tx/75275e7192a292f293a74604ca1f385b933f8025753d66c3853ee0b421f13373) |
| **Agent path payment: −8.0000100 XLM → merchant +1.0000000 USDX** | [`6ce70730…`](https://stellar.expert/explorer/testnet/tx/6ce707305c22f06cb8451ba1cb99aa4009082b6950fcb425c0d24d724a44c989) |

Result: HTTP 402 → pay → HTTP 200 with receipt; replaying the same tx hash returns
`402 payment_rejected / replay_tx_already_used`. Merchant ends with exactly
`1.0000000 USDX` and `0.0000000 XLM` (its reserves are sponsored).

## Code layout

| File | What it does |
|---|---|
| `src/invoice.js` | Pure invoice creation + payment-validation rules (memo, amount, destination, expiry, replay). Fully unit-tested, no network. |
| `src/server.js` | The 402 gateway (Node built-in HTTP, no framework). Verifies payments via Horizon. |
| `src/stellar.js` | Testnet helpers: Friendbot funding, sponsored account/trustline creation, retry-safe submission. |
| `src/demo.js` | One-command end-to-end proof on testnet. |
| `test/invoice.test.js` | 9 tests covering acceptance and every rejection reason. |

## Who it's for

- **API/data providers** who want to sell single calls to agents and scripts without
  accounts, API keys, or card processing — price in USD, get paid in a USD asset.
- **Agent builders** whose agents hold XLM (or any Stellar asset with a DEX path) and need
  to pay for tools autonomously, with an on-chain receipt for every call.
- **Platforms onboarding new users/agents** who want zero-reserve accounts via sponsorship.

## Honest limitations & next steps

- Testnet prototype: `USDX` is a self-issued test asset. On mainnet this would price in a
  regulated stablecoin (e.g. USDC on Stellar) and rely on existing DEX liquidity instead of
  a demo market maker.
- Invoice/replay state is in-memory; production needs a persistent store.
- The premium payload is a placeholder — swap in a real paid tool/API result.
- Natural extensions: fee-bump sponsorship so agents need no XLM for fees either,
  Soroban escrow for pay-on-delivery/refunds, SEP-7 payment links for human payers,
  and multi-asset pricing (pay in any asset with a path to the priced asset — already
  possible via path payments, just not exposed in the invoice yet).

## License

MIT
