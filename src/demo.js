// Orbit402 end-to-end demo on Stellar TESTNET. One command: `npm run demo`
//
// What it proves, with real testnet transactions (no mocks, no mainnet funds):
//   1. Sponsored-reserve onboarding: merchant + agent accounts are created with
//      0 XLM; the sponsor pays their reserves, and the merchant's USDX
//      trustline reserve is sponsored too.
//   2. A test USD asset (USDX) is issued and a market maker posts a DEX offer,
//      creating the XLM -> USDX conversion path.
//   3. The agent calls the paid API, gets HTTP 402 + invoice, and pays with a
//      path payment: the agent spends XLM, the merchant receives exactly
//      1.0000000 USDX, bound to the invoice by a memo hash.
//   4. The gateway verifies the payment on Horizon and serves the data (200).
//   5. Replaying the same transaction hash is rejected.
import * as StellarSdk from '@stellar/stellar-sdk';
import { writeFileSync, mkdirSync } from 'node:fs';
import {
  fundWithFriendbot,
  submitTx,
  createSponsoredAccount,
  addSponsoredTrustline,
  getBalances,
  explorerTx,
  explorerAccount,
} from './stellar.js';
import { createGateway } from './server.js';

const log = (...a) => console.log(...a);
const step = (n, title) => log(`\n[${n}] ${title}`);
const showTx = (label, res) => log(`    ${label}: ${res.hash}\n      ${explorerTx(res.hash)}`);

async function main() {
  const issuer = StellarSdk.Keypair.random();
  const sponsor = StellarSdk.Keypair.random();
  const marketMaker = StellarSdk.Keypair.random();
  const merchant = StellarSdk.Keypair.random();
  const agent = StellarSdk.Keypair.random();
  const USDX = new StellarSdk.Asset('USDX', issuer.publicKey());
  const evidence = { network: 'stellar-testnet', ranAt: new Date().toISOString(), accounts: {}, transactions: {} };

  for (const [name, kp] of Object.entries({ issuer, sponsor, marketMaker, merchant, agent })) {
    evidence.accounts[name] = { publicKey: kp.publicKey(), explorer: explorerAccount(kp.publicKey()) };
    log(`${name.padEnd(12)} ${kp.publicKey()}`);
  }
  // Testnet secrets stay local (gitignored, mode 600) so the demo accounts can be inspected later.
  mkdirSync(new URL('../.local/', import.meta.url), { recursive: true });
  writeFileSync(
    new URL('../.local/demo-secrets.json', import.meta.url),
    JSON.stringify(Object.fromEntries(Object.entries({ issuer, sponsor, marketMaker, merchant, agent }).map(([k, v]) => [k, v.secret()])), null, 2),
    { mode: 0o600 },
  );

  step(1, 'Funding issuer, sponsor and market maker with Friendbot (testnet only)');
  for (const [name, kp] of [['issuer', issuer], ['sponsor', sponsor], ['marketMaker', marketMaker]]) {
    await fundWithFriendbot(kp.publicKey());
    log(`    ${name} funded`);
  }

  step(2, 'Sponsored-reserve onboarding: merchant + agent created with 0 XLM');
  evidence.transactions.createMerchantSponsored = (await createSponsoredAccount(sponsor, merchant)).hash;
  showTx('merchant account (reserve sponsored)', { hash: evidence.transactions.createMerchantSponsored });
  evidence.transactions.createAgentSponsored = (await createSponsoredAccount(sponsor, agent)).hash;
  showTx('agent account (reserve sponsored)', { hash: evidence.transactions.createAgentSponsored });

  step(3, 'Merchant USDX trustline (reserve sponsored) + market maker trustline');
  evidence.transactions.merchantTrustlineSponsored = (await addSponsoredTrustline(sponsor, merchant, USDX)).hash;
  showTx('merchant trustline', { hash: evidence.transactions.merchantTrustlineSponsored });
  await submitTx(marketMaker, [StellarSdk.Operation.changeTrust({ asset: USDX })]);

  step(4, 'Issuing 1,000 USDX to the market maker; posting DEX offer (sell USDX @ 8 XLM)');
  evidence.transactions.issueUsdx = (
    await submitTx(issuer, [
      StellarSdk.Operation.payment({ destination: marketMaker.publicKey(), asset: USDX, amount: '1000' }),
    ])
  ).hash;
  showTx('issue USDX', { hash: evidence.transactions.issueUsdx });
  evidence.transactions.marketMakerOffer = (
    await submitTx(marketMaker, [
      StellarSdk.Operation.manageSellOffer({
        selling: USDX,
        buying: StellarSdk.Asset.native(),
        amount: '500',
        price: '8',
      }),
    ])
  ).hash;
  showTx('DEX offer USDX->XLM', { hash: evidence.transactions.marketMakerOffer });

  step(5, 'Sponsor tops up the agent with 100 XLM (agent itself holds no reserve)');
  evidence.transactions.fundAgent = (
    await submitTx(sponsor, [
      StellarSdk.Operation.payment({ destination: agent.publicKey(), asset: StellarSdk.Asset.native(), amount: '100' }),
    ])
  ).hash;
  showTx('fund agent', { hash: evidence.transactions.fundAgent });

  step(6, 'Starting Orbit402 gateway (price: 1.0000000 USDX per call)');
  const { server } = createGateway({
    merchantPublicKey: merchant.publicKey(),
    assetCode: 'USDX',
    assetIssuer: issuer.publicKey(),
    price: '1.0000000',
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  log(`    gateway at ${base}`);

  try {
    step(7, 'Agent calls GET /api/premium without payment -> expect HTTP 402 + invoice');
    const first = await fetch(`${base}/api/premium`);
    const invoiceBody = await first.json();
    log(`    HTTP ${first.status}`, JSON.stringify(invoiceBody.invoice));
    if (first.status !== 402) throw new Error('expected 402');
    const invoice = invoiceBody.invoice;
    evidence.invoice = invoice;

    step(8, 'Agent pays with a PATH PAYMENT: sends XLM, merchant receives exactly 1 USDX');
    const agentBefore = await getBalances(agent.publicKey());
    const payRes = await submitTx(
      agent,
      [
        StellarSdk.Operation.pathPaymentStrictReceive({
          sendAsset: StellarSdk.Asset.native(),
          sendMax: '12',
          destination: merchant.publicKey(),
          destAsset: USDX,
          destAmount: invoice.amount,
          path: [],
        }),
      ],
      { memo: StellarSdk.Memo.hash(Buffer.from(invoice.memoHashHex, 'hex')) },
    );
    evidence.transactions.agentPathPayment = payRes.hash;
    showTx('agent path payment', payRes);

    step(9, 'Agent retries with x-invoice-id + x-payment-tx -> gateway verifies on Horizon');
    const second = await fetch(`${base}/api/premium`, {
      headers: { 'x-invoice-id': invoice.id, 'x-payment-tx': payRes.hash },
    });
    const data = await second.json();
    log(`    HTTP ${second.status}`, JSON.stringify(data.receipt ?? data));
    if (second.status !== 200) throw new Error('expected 200 after payment');
    evidence.receipt = data.receipt;

    step(10, 'Replay attack: same tx hash again -> expect rejection');
    const replay = await fetch(`${base}/api/premium`, {
      headers: { 'x-invoice-id': invoice.id, 'x-payment-tx': payRes.hash },
    });
    const replayBody = await replay.json();
    log(`    HTTP ${replay.status}`, JSON.stringify(replayBody));
    if (replay.status === 200) throw new Error('replay was NOT rejected');
    evidence.replayRejected = replayBody;

    step(11, 'Final balances');
    evidence.balances = {
      agentBefore,
      agentAfter: await getBalances(agent.publicKey()),
      merchantAfter: await getBalances(merchant.publicKey()),
    };
    log('    agent before ', JSON.stringify(evidence.balances.agentBefore));
    log('    agent after  ', JSON.stringify(evidence.balances.agentAfter));
    log('    merchant     ', JSON.stringify(evidence.balances.merchantAfter));
  } finally {
    server.close();
  }

  writeFileSync(new URL('../demo-output.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
  log('\nDemo OK. Evidence written to demo-output.json');
}

main().catch((e) => {
  console.error('\nDemo FAILED:', e?.response?.data ?? e);
  process.exit(1);
});
