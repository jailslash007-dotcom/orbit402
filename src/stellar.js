// Thin Stellar testnet helpers shared by the demo and the gateway.
// Everything here targets testnet only; no mainnet keys or funds are involved.
import * as StellarSdk from '@stellar/stellar-sdk';

export const HORIZON_URL = process.env.HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
export const FRIENDBOT_URL = process.env.FRIENDBOT_URL ?? 'https://friendbot.stellar.org';
export const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;

export const horizon = new StellarSdk.Horizon.Server(HORIZON_URL);
export const explorerTx = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerAccount = (id) => `https://stellar.expert/explorer/testnet/account/${id}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retry a Horizon read on network-level failures (Horizon HTTP errors are not retried). */
export async function withRetry(fn, attempts = 6) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e?.response?.status) throw e;
      lastError = e;
      await sleep(2000 * (i + 1));
    }
  }
  throw lastError;
}

export const loadAccount = (publicKey) => withRetry(() => horizon.loadAccount(publicKey));

/** Fund a fresh testnet account with Friendbot (10,000 test XLM). Retries transient failures. */
export async function fundWithFriendbot(publicKey, attempts = 5) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
      if (res.ok) return await res.json();
      lastError = new Error(`friendbot HTTP ${res.status}`);
    } catch (e) {
      lastError = e;
    }
    await sleep(2000 * (i + 1));
  }
  throw lastError;
}

/**
 * Build, sign and submit a transaction from `sourceKeypair` with the given operations.
 * Network-level failures are retried safely: before resubmitting the same
 * envelope we check whether its hash already landed on Horizon, so a retry
 * can never double-apply the transaction. Horizon rejections (bad sequence,
 * insufficient balance, ...) are thrown immediately with their result codes.
 */
export async function submitTx(sourceKeypair, operations, { memo, extraSigners = [], timeout = 180 } = {}) {
  const account = await loadAccount(sourceKeypair.publicKey());
  const builder = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  for (const op of operations) builder.addOperation(op);
  if (memo) builder.addMemo(memo);
  const tx = builder.setTimeout(timeout).build();
  tx.sign(sourceKeypair, ...extraSigners);
  const hash = tx.hash().toString('hex');

  let lastError;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await horizon.submitTransaction(tx);
    } catch (e) {
      if (e?.response?.data) throw e; // Horizon rejected it: retrying won't help.
      lastError = e;
      try {
        return await horizon.transactions().transaction(hash).call(); // it landed after all
      } catch { /* not on chain yet: fall through to retry */ }
      await sleep(3000 * (attempt + 1));
    }
  }
  throw lastError;
}

/**
 * Create an account whose base reserve is paid by `sponsorKeypair`
 * (sponsored reserves, CAP-33). The new account starts with 0 XLM and can
 * spend every stroop it later receives — onboarding without a reserve lock-up.
 */
export async function createSponsoredAccount(sponsorKeypair, newKeypair) {
  return submitTx(
    sponsorKeypair,
    [
      StellarSdk.Operation.beginSponsoringFutureReserves({ sponsoredId: newKeypair.publicKey() }),
      StellarSdk.Operation.createAccount({ destination: newKeypair.publicKey(), startingBalance: '0' }),
      StellarSdk.Operation.endSponsoringFutureReserves({ source: newKeypair.publicKey() }),
    ],
    { extraSigners: [newKeypair] },
  );
}

/** Add a trustline whose reserve is sponsored, so the holder needs no XLM for it. */
export async function addSponsoredTrustline(sponsorKeypair, holderKeypair, asset) {
  return submitTx(
    sponsorKeypair,
    [
      StellarSdk.Operation.beginSponsoringFutureReserves({ sponsoredId: holderKeypair.publicKey() }),
      StellarSdk.Operation.changeTrust({ asset, source: holderKeypair.publicKey() }),
      StellarSdk.Operation.endSponsoringFutureReserves({ source: holderKeypair.publicKey() }),
    ],
    { extraSigners: [holderKeypair] },
  );
}

export async function getBalances(publicKey) {
  const account = await loadAccount(publicKey);
  return account.balances.map((b) => ({
    asset: b.asset_type === 'native' ? 'XLM' : `${b.asset_code}:${b.asset_issuer.slice(0, 8)}…`,
    balance: b.balance,
  }));
}
