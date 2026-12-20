# DoraHacks submission draft

## Title

Orbit Guard: a spend limit an AI agent cannot talk its way past

## One line

A Soroban contract that holds the money, enforces a daily cap and a recipient allowlist, and rejects any payment that breaks them.

## Description

Agents can hold Stellar funds now. The part that is missing is a limit the agent cannot argue with. A prompt-level budget is a suggestion. Orbit Guard puts the budget on-chain, where the agent cannot edit it.

The owner sets three things once: the token, a daily cap, and the addresses the guard may pay. After that the agent calls `pay_as_agent(agent, to, amount)`; it proves it is the configured agent with its own signature, and the transfer runs against the owner's one-time `approve` of the guard, so the money stays in the owner's wallet. The contract checks the recipient against the allowlist, rolls the 24 hour window, compares the day's total against the cap, and only then transfers. Anything else returns an error code and no funds move.

Every allowed payment emits a `Spend` event with the recipient, the amount, and the running total for the day. The console in `web/` reads those events and the live counters from testnet, so a person can see what the agent spent without trusting the agent's own report.

## What is live on testnet

- Contract `CBRCOKRS6IJTACNE4TAOKQP5FDP4VMQ2J5W7FTBRDN45I3ZWPWM5CBEP`
- Deploy: https://stellar.expert/explorer/testnet/tx/aa8fd6d8637f0eb65c341f8bde84faf2afb21f56dbca1e5d2507143eaecda32f
- Cap set to 100 XLM with one allowed recipient: https://stellar.expert/explorer/testnet/tx/f67df8022fa2ded7e312453bd488f589453bf281522dcdfca735a1147d1bf8b2
- Owner sets the agent: https://stellar.expert/explorer/testnet/tx/f8b03687c1c6f2325f21e92bb91996c1b031bca5e90acdd3b00377ad05b15db1
- Owner approves the guard on the token (SEP-41 `approve`, spender = the guard): https://stellar.expert/explorer/testnet/tx/347e7b44ab29600bf9321578c98104f819deeb98c5b64cf0db81f5110e2ed82c
- The agent pays 25 XLM to the allowed recipient, with a `Spend` event: https://stellar.expert/explorer/testnet/tx/1d64d115c521a44619e7be5912bc069657b64f9476539ae85e91694f9695f3bf
- A 90 XLM payment over the cap was rejected during simulation with `Error(Contract, #5)` (`OverDailyLimit`) and never reached the ledger. No funds moved.

## Run it

```
python3 -m http.server 8099 --directory web
```

Fourteen contract tests: `cargo test`.

## What is not done

- No mainnet deploy.
- No wallet connection, so the console cannot approve a payment.
- One cap per day for all recipients, no per-recipient limits.
