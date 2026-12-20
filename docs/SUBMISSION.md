# DoraHacks submission draft

## Title

Orbit Guard: a spend limit an AI agent cannot talk its way past

## One line

A Soroban contract that holds the money, enforces a daily cap and a recipient allowlist, and rejects any payment that breaks them.

## Description

Agents can hold Stellar funds now. The part that is missing is a limit the agent cannot argue with. A prompt-level budget is a suggestion. Orbit Guard puts the budget on-chain, where the agent cannot edit it.

The owner sets three things once: the token, a daily cap, and the addresses the guard may pay. After that the agent calls `pay(to, amount)`. The contract checks the recipient against the allowlist, rolls the 24 hour window, compares the day's total against the cap, and only then transfers. Anything else returns an error code and no funds move.

Every allowed payment emits a `Spend` event with the recipient, the amount, and the running total for the day. The console in `web/` reads those events and the live counters from testnet, so a person can see what the agent spent without trusting the agent's own report.

## What is live on testnet

- Contract `CDJ6VJEHWUWDVB7UAKZTPHXG3RLAD4RMKBZWXTZWWRSU2RR3BXKLEO2O`
- Deploy: https://stellar.expert/explorer/testnet/tx/6415e5a3c24bd3b1c4cba7d1f7e3e4e1772ad79a9282c5db57185a4c4e46f27f
- Cap set to 100 XLM with one allowed recipient: https://stellar.expert/explorer/testnet/tx/b53bf79b79a977eaa3d5f08f7c80e3bd243ce9790e5e78f60b4c31a891784b58
- Payment of 25 XLM to the allowed recipient, with a `Spend` event: https://stellar.expert/explorer/testnet/tx/22dcf2db1fe5e73442ca156f403ccbe45d999735396f120ee286cb38c3458aa2
- A 90 XLM payment over the cap was rejected during simulation with `Error(Contract, #5)` (`OverDailyLimit`) and never reached the ledger. No funds moved.

## Run it

```
python3 -m http.server 8099 --directory web
```

Six contract tests: `cargo test`.

## What is not done

- No mainnet deploy.
- No wallet connection, so the console cannot approve a payment.
- One cap per day for all recipients, no per-recipient limits.
