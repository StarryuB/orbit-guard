# Orbit Guard

A spend guard for an AI agent that holds Stellar funds. The guard holds the daily cap, the allowlist and the agent address on-chain; the owner approves the guard once on the token (SEP-41 `approve`), and every payment it lets through is checked against the cap. The agent asks the contract to pay; it never holds the key to the money, so the guard can only ever move what the owner allowed. The contract checks the recipient and the remaining budget before any token moves, then emits a `Spend` event.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit). Soroban contract in Rust, read-only console in plain HTML and JS.

## What runs on testnet today

| Item | Value |
|---|---|
| Contract | `CBRCOKRS6IJTACNE4TAOKQP5FDP4VMQ2J5W7FTBRDN45I3ZWPWM5CBEP` |
| Deploy | [aa8fd6d8…da32f](https://stellar.expert/explorer/testnet/tx/aa8fd6d8637f0eb65c341f8bde84faf2afb21f56dbca1e5d2507143eaecda32f) |
| Init: cap 100 XLM, one allowed recipient | [f67df802…bf8b2](https://stellar.expert/explorer/testnet/tx/f67df8022fa2ded7e312453bd488f589453bf281522dcdfca735a1147d1bf8b2) |
| Owner sets the agent | [f8b03687…15db1](https://stellar.expert/explorer/testnet/tx/f8b03687c1c6f2325f21e92bb91996c1b031bca5e90acdd3b00377ad05b15db1) |
| Owner approves the guard on the token | [347e7b44…ed82c](https://stellar.expert/explorer/testnet/tx/347e7b44ab29600bf9321578c98104f819deeb98c5b64cf0db81f5110e2ed82c) |
| Agent pays 25 XLM inside the cap | [1d64d115…5f3bf](https://stellar.expert/explorer/testnet/tx/1d64d115c521a44619e7be5912bc069657b64f9476539ae85e91694f9695f3bf) |
| Agent pays 1 XLM, then 1 XLM again | [3c89c2ed…5a606](https://stellar.expert/explorer/testnet/tx/3c89c2ed365cd8fbb5a5951fd2442453d5a379f31e386a7b04099ea442c5a606) and [9805c34c…ee532](https://stellar.expert/explorer/testnet/tx/9805c34ce2fea52c0908117cc9a3bc74991d5e0939181d3aa58f4134cc6ee532) |

A 90 XLM payment is rejected at simulation with `Error(Contract, #5)` (`OverDailyLimit`); no transaction exists for it.
The contract reports `spent_today` = 270000000 and `remaining` = 730000000 stroops: 27 XLM of the 100 XLM cap is spent, and `agent` returns the address the owner set.

## Run the console

```
python3 -m http.server 8099 --directory web
```

Open http://127.0.0.1:8099. It reads the contract from Soroban testnet on load, so it needs a network. No build step, and nothing to install to view it.

### Check the console

```
cd web && npm install && npm run check:ui
```

The page has no dependencies; this only installs Playwright. The check serves `web/`, opens it in Chromium against the live contract, and asserts what a person sees: the three totals add up, the allowlist is drawn, the payment count matches the rendered rows, a failed RPC shows dashes instead of numbers, and the phone layout stacks with labels. It writes one screenshot per state into `web/screenshots/`.

## Test the contract

```
cargo test
```

Fourteen tests run against the real contract entry points:

- An allowed payment moves tokens and adds to the day's total.
- An over-cap payment is rejected and leaves balances alone.
- A recipient outside the list is rejected.
- The spend window rolls over after 24 hours.
- Removing a recipient blocks payment.
- A zero amount is rejected.
- An agent the owner configured pays inside the same cap and allowlist.
- A payment from an address that is not the configured agent is rejected.
- An agent payment with no owner allowance is rejected.
- Revoking the agent stops agent payments.
- The admin surface stays owner-only.

Measured with `cargo test` on this commit: **14 passed, 0 failed** (`soroban-sdk` 30.1.0).

## Deploy your own

```
./scripts/deploy.sh
```

It builds the wasm, creates and funds a testnet key if missing, deploys, and prints the contract ID.

## How a payment is decided

`pay(to, amount)` runs these checks in order. The first one that fails returns an error and nothing moves.

1. The caller is the owner. `owner.require_auth()`.
2. `amount` is greater than zero.
3. `to` is in the allowlist.
4. The spend window is current; if 24 hours have passed since it opened, the counter resets.
5. `spent + amount` does not exceed the daily cap.

Then it transfers the token and emits `Spend { to, amount, total }`.

`pay_as_agent(agent, to, amount)` runs the same checks through one shared helper, with one difference: the address stored by `set_agent` must match the `agent` argument and prove it with its own signature (`agent.require_auth()`), and the transfer runs as `transfer_from` against the owner's allowance instead of `transfer` from the owner. The allowlist, window and cap apply exactly as on the owner path.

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
| `set_agent` | `agent: address` | `Result<(), Error>` |
| `clear_agent` | none | `Result<(), Error>` |
| `agent` | none | `Option<address>` |
| `pay_as_agent` | `agent: address`, `to: address`, `amount: i128` | `Result<i128, Error>` (total spent today) |

Errors: `1` NotInitialized, `2` AlreadyInitialized, `3` InvalidAmount, `4` RecipientNotAllowed, `5` OverDailyLimit, `6` AgentNotSet, `7` NotAgent.

All amounts are `i128` in stroops. 1 XLM is 10,000,000 stroops.

## Limits

- The console reads the last 8,000 ledgers (`LEDGER_WINDOW` in `web/app.js`), the most one event query returns, and says so on the page.
- One token per guard. The token address is fixed at `init`.
- The console is read-only. It never asks for a key and cannot spend.

## Not done

- No mainnet deployment.
- No wallet connection in the console, so a person cannot approve a payment from the page.
- No per-recipient caps. The cap is one number for the whole day.
