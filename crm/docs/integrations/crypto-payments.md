# Crypto payments (USDT)

ADR 0031. Code: `packages/store/src/chain.ts`. Checked against the official docs on 2026-10-08.

## What counts as paid

Only `Transfer(address,address,uint256)` events (topic
`0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef`) emitted by the official USDT
contract whose recipient (third topic) is our wallet. Amounts are summed per transaction and
converted to USD cents (USDT = USD 1:1).

| Network                 | USDT contract                                | Decimals | Final when                             |
| ----------------------- | -------------------------------------------- | -------- | -------------------------------------- |
| Tron (TRC20)            | `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`         | 6        | solidified (TronGrid `walletsolidity`) |
| BNB Smart Chain (BEP20) | `0x55d398326f99059fF775485246999027B3197955` | 18       | 15 confirmations                       |
| Ethereum (ERC20)        | `0xdAC17F958D2ee523a2206206994597C13D831ec7` | 6        | 12 confirmations                       |

## Tron: TronGrid

`POST {TRON_API_URL}/walletsolidity/gettransactioninfobyid` with `{"value": "<txid>"}` and, when
set, header `TRON-PRO-API-KEY`. Docs: https://developers.tron.network/reference/gettransactioninfobyid-1

- Returns only solidified transactions; an empty object `{}` means "not final yet or unknown".
- `result: "FAILED"` or `receipt.result` other than `SUCCESS` means the transaction failed.
- `log[].address` is the contract in hex **without** the `41` prefix; topics are hex without `0x`.
  Our Base58 wallet address is decoded (Base58Check, version byte `0x41`) to the same 20 bytes.
- `blockTimeStamp` is in milliseconds.

Keyless TronGrid is heavily rate-limited. Create a free key at https://www.trongrid.io (sign up,
Dashboard, API Keys) and put it in the server's `.env` as `TRON_API_KEY`.

## BNB Smart Chain and Ethereum: JSON-RPC

Standard Ethereum JSON-RPC (https://ethereum.org/en/developers/docs/apis/json-rpc/):
`eth_getTransactionReceipt` (null = not mined yet; `status` `0x1` = success; `logs[]`),
`eth_blockNumber` for confirmations, `eth_getBlockByNumber(blockNumber, false)` for `timestamp`
(seconds). Defaults: `https://bsc-dataseed.bnbchain.org` (BNB Chain's public endpoint) and
`https://ethereum-rpc.publicnode.com`; any provider's URL can go in `BSC_RPC_URL` / `ETH_RPC_URL`.

## Rules

- A transaction id pays one order (`unique(network, tx_hash)`).
- Made no earlier than 15 minutes before the order.
- Accepted when at most 1% or USD 1 short, whichever is larger.
- Not final: checked again after 20 s, doubling to every 10 minutes; after 300 checks (about
  48 hours) it waits for staff.
- Short, failed, sent elsewhere or receipt only: waits for staff with the reason shown.
- Explorer links shown to clients and staff: tronscan.org, bscscan.com, etherscan.io.
