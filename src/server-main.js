// Standalone gateway entry point (`npm start`).
// For the self-contained proof, run `npm run demo` instead — it sets up
// testnet accounts, liquidity and the gateway, then pays for a call.
// To run the gateway on its own you need a merchant account that already
// trusts the priced asset:
//   MERCHANT_PUBLIC_KEY=G... ASSET_CODE=USDX ASSET_ISSUER=G... PRICE=1 npm start
import { createGateway } from './server.js';

const { MERCHANT_PUBLIC_KEY, ASSET_CODE = 'USDX', ASSET_ISSUER, PRICE = '1.0000000', PORT = '4020' } = process.env;
if (!MERCHANT_PUBLIC_KEY || !ASSET_ISSUER) {
  console.error('Set MERCHANT_PUBLIC_KEY and ASSET_ISSUER (see comment at top of src/server-main.js), or run `npm run demo`.');
  process.exit(1);
}

const { server } = createGateway({
  merchantPublicKey: MERCHANT_PUBLIC_KEY,
  assetCode: ASSET_CODE,
  assetIssuer: ASSET_ISSUER,
  price: PRICE,
});
server.listen(Number(PORT), () => {
  console.log(`Orbit402 gateway on http://127.0.0.1:${PORT} — GET /api/premium costs ${PRICE} ${ASSET_CODE}`);
});
