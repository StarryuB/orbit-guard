# Orbit Guard

A spend guard for an AI agent that holds Stellar funds. The owner keeps the money in a Soroban contract, with a daily cap and a list of allowed recipients. The agent asks the contract to pay. The contract checks the recipient and the remaining budget before any token moves, then emits a `Spend` event.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit). Soroban contract in Rust, read-only console in plain HTML and JS.

## What runs on testnet today

| Item | Value |
|---|---|
| Contract | `CDJ6VJEHWUWDVB7UAKZTPHXG3RLAD4RMKBZWXTZWWRSU2RR3BXKLEO2O` |
| Deploy | [6415e5a3…6f27f](https://stellar.expert/explorer/testnet/tx/6415e5a3c24bd3b1c4cba7d1f7e3e4e1772ad79a9282c5db57185a4c4e46f27f) |
| Set cap 100 XLM and one allowed recipient | [b53bf79b…84b58](https://stellar.expert/explorer/testnet/tx/b53bf79b79a977eaa3d5f08f7c80e3bd243ce9790e5e78f60b4c31a891784b58) |
| Pay 25 XLM to the allowed recipient | [22dcf2db…58aa2](https://stellar.expert/explorer/testnet/tx/22dcf2db1fe5e73442ca156f403ccbe45d999735396f120ee286cb38c3458aa2) |
| Pay 90 XLM, over the cap | The 90 XLM payment was rejected in simulation with `Error(Contract, #5)` (`OverDailyLimit`); nothing was ever submitted, so no funds moved. |

After the allowed payment the contract reports `spent_today` = 250000000 and `remaining` = 750000000 stroops.

## Run the console

```
python3 -m http.server 8099 --directory web
```

Open http://127.0.0.1:8099. It reads the contract from Soroban testnet on load, so it needs a network connection. No build step and nothing to install.

### Check the console

```
cd web && npm install && npm run check:ui
```

The page itself still has no dependencies; this only installs Playwright. The check serves `web/`, opens it in Chromium against the live contract, and asserts what a person sees: the three totals add up, the allowlist is drawn, the payment count matches the rendered rows, a failed RPC shows dashes instead of numbers, and the phone layout stacks with labels. It writes one screenshot per state into `web/screenshots/`.

## Test the contract

```
cargo test
```

Six tests run against the real contract entry points:

- An allowed payment moves tokens and adds to the day's total.
- An over-cap payment is rejected and leaves balances alone.
- A recipient outside the list is rejected.
- The spend window rolls over after 24 hours.
- Removing a recipient blocks payment.
- A zero amount is rejected.

## Deploy your own

```
./scripts/deploy.sh
```

It builds the wasm and creates a testnet key if one is missing, then funds it from friendbot, deploys, and prints the contract ID.

## How a payment is decided

`pay(to, amount)` runs these checks in order. The first one that fails returns an error and nothing moves.

1. The caller is the owner. `owner.require_auth()`.
2. `amount` is greater than zero.
3. `to` is in the allowlist.
4. The spend window is current. If 24 hours have passed since the window opened, the counter resets.
5. `spent + amount` does not exceed the daily cap.

Then it transfers the token and emits `Spend { to, amount, total }`.

## Interface

| Function | Arguments | Returns |
|---|---|---|
| `init` | `owner: address`, `token: address`, `daily_limit: i128`, `allowlist: vec<address>` | `Result<(), Error>` |
| `set_limit` | `daily_limit: i128` | `Result<(), Error>` |
| `allow` | `recipient: address` | `Result<(), Error>` |
| `disallow` | `recipient: address` | `Result<(), Error>` |
| `pay` | `to: address`, `amount: i128` | `Result<i128, Error>` (total spent today) |
| `daily_limit` | none | `i128` |
| `spent_today` | none | `i128` |
| `remaining` | none | `i128` |
| `recipients` | none | `vec<address>` |

Errors: `1` NotInitialized, `2` AlreadyInitialized, `3` InvalidAmount, `4` RecipientNotAllowed, `5` OverDailyLimit.

All amounts are `i128` in stroops. 1 XLM is 10,000,000 stroops.

## Limits

- The console reads the last 8,000 ledgers (`LEDGER_WINDOW` in `web/app.js`), the span one event query returns. It shows payments from that window and says so on the page.
- One token per guard. The token address is fixed at `init`.
- The console is read-only. It never asks for a key and cannot spend.

## Not done

- No mainnet deployment.
- No wallet connection in the console, so a person cannot approve a payment from the page.
- No per-recipient caps. The cap is one number for the whole day.
