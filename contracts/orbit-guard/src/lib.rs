#![no_std]
use soroban_sdk::{contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, Vec};

/// One day, in seconds. The spend window rolls over on this boundary.
const DAY: u64 = 86_400;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Token,
    DailyLimit,
    Allowlist,
    Spent,
    WindowStart,
    Agent,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    AlreadyInitialized = 2,
    InvalidAmount = 3,
    RecipientNotAllowed = 4,
    OverDailyLimit = 5,
    AgentNotSet = 6,
    NotAgent = 7,
}

fn owner(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Owner)
        .ok_or(Error::NotInitialized)
}

fn limit(env: &Env) -> i128 {
    env.storage().instance().get(&DataKey::DailyLimit).unwrap_or(0)
}

fn spent(env: &Env) -> i128 {
    env.storage().instance().get(&DataKey::Spent).unwrap_or(0)
}

fn allowlist(env: &Env) -> Vec<Address> {
    env.storage()
        .instance()
        .get(&DataKey::Allowlist)
        .unwrap_or(Vec::new(env))
}

fn is_allowed(env: &Env, recipient: &Address) -> bool {
    for entry in allowlist(env).iter() {
        if &entry == recipient {
            return true;
        }
    }
    false
}

/// The address the owner has authorised to spend without signing itself.
fn agent_of(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::Agent)
}

fn window_start(env: &Env) -> u64 {
    let now = env.ledger().timestamp();
    env.storage()
        .instance()
        .get(&DataKey::WindowStart)
        .unwrap_or(now)
}

/// What the window would show right now, without writing anything.
fn effective_spent(env: &Env) -> i128 {
    if env.ledger().timestamp() >= window_start(env).saturating_add(DAY) {
        0
    } else {
        spent(env)
    }
}

/// Roll the spend counter over once the window has elapsed.
fn roll_window(env: &Env) -> i128 {
    let now = env.ledger().timestamp();
    if now >= window_start(env).saturating_add(DAY) {
        env.storage().instance().set(&DataKey::WindowStart, &now);
        env.storage().instance().set(&DataKey::Spent, &0i128);
        0
    } else {
        spent(env)
    }
}

/// Emitted on every payment the guard allows through.
#[contractevent]
pub struct Spend {
    #[topic]
    pub to: Address,
    pub amount: i128,
    pub total: i128,
}

#[contract]
pub struct OrbitGuard;

#[contractimpl]
impl OrbitGuard {
    /// Set up the guard once: who owns the funds, which token, the daily cap,
    /// and who the owner is allowed to pay.
    pub fn init(
        env: Env,
        owner: Address,
        token: Address,
        daily_limit: i128,
        allowlist: Vec<Address>,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Owner) {
            return Err(Error::AlreadyInitialized);
        }
        if daily_limit <= 0 {
            return Err(Error::InvalidAmount);
        }
        owner.require_auth();

        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::DailyLimit, &daily_limit);
        env.storage().instance().set(&DataKey::Allowlist, &allowlist);
        env.storage().instance().set(&DataKey::Spent, &0i128);
        env.storage()
            .instance()
            .set(&DataKey::WindowStart, &env.ledger().timestamp());
        Ok(())
    }

    /// Owner changes the daily cap.
    pub fn set_limit(env: Env, daily_limit: i128) -> Result<(), Error> {
        let owner = owner(&env)?;
        owner.require_auth();
        if daily_limit <= 0 {
            return Err(Error::InvalidAmount);
        }
        env.storage().instance().set(&DataKey::DailyLimit, &daily_limit);
        Ok(())
    }

    /// Owner adds a recipient the guard may pay.
    pub fn allow(env: Env, recipient: Address) -> Result<(), Error> {
        let owner = owner(&env)?;
        owner.require_auth();
        if !is_allowed(&env, &recipient) {
            let mut list = allowlist(&env);
            list.push_back(recipient);
            env.storage().instance().set(&DataKey::Allowlist, &list);
        }
        Ok(())
    }

    /// Owner removes a recipient from the allowlist.
    pub fn disallow(env: Env, recipient: Address) -> Result<(), Error> {
        let owner = owner(&env)?;
        owner.require_auth();
        let mut kept = Vec::new(&env);
        for entry in allowlist(&env).iter() {
            if entry != recipient {
                kept.push_back(entry);
            }
        }
        env.storage().instance().set(&DataKey::Allowlist, &kept);
        Ok(())
    }

    /// Owner sets the one address allowed to spend on its behalf.
    pub fn set_agent(env: Env, agent: Address) -> Result<(), Error> {
        let owner = owner(&env)?;
        owner.require_auth();
        env.storage().instance().set(&DataKey::Agent, &agent);
        Ok(())
    }

    /// Owner revokes the agent. After this no address can spend without the
    /// owner's own signature again.
    pub fn clear_agent(env: Env) -> Result<(), Error> {
        let owner = owner(&env)?;
        owner.require_auth();
        env.storage().instance().remove(&DataKey::Agent);
        Ok(())
    }

    /// The address currently authorised to spend, if any.
    pub fn agent(env: Env) -> Option<Address> {
        agent_of(&env)
    }

    /// The owner asks the guard to pay `to`. The guard checks the allowlist and
    /// the remaining daily budget before it moves any funds.
    pub fn pay(env: Env, to: Address, amount: i128) -> Result<i128, Error> {
        let owner = owner(&env)?;
        owner.require_auth();
        spend(&env, &owner, to, amount, Source::Owner)
    }

    /// The agent spends from the owner's balance inside the same guard rails.
    ///
    /// No owner signature is required: `agent` proves it is the address the
    /// owner set with [`set_agent`](Self::set_agent) by authorising this call
    /// itself. Every other check `pay` makes still applies, in the same order.
    ///
    /// The funds stay in the owner's wallet. The owner grants the guard a
    /// token allowance once (SEP-41 `approve` on the token, spender = this
    /// contract); the transfer then runs as `transfer_from`, so the guard can
    /// only ever move what the owner approved and the daily cap still applies
    /// on top.
    pub fn pay_as_agent(
        env: Env,
        agent: Address,
        to: Address,
        amount: i128,
    ) -> Result<i128, Error> {
        let owner = owner(&env)?;
        let stored = agent_of(&env).ok_or(Error::AgentNotSet)?;
        if stored != agent {
            return Err(Error::NotAgent);
        }
        agent.require_auth();
        spend(&env, &owner, to, amount, Source::Allowance)
    }

    /// Daily cap.
    pub fn daily_limit(env: Env) -> i128 {
        limit(&env)
    }

    /// Amount spent in the current window.
    pub fn spent_today(env: Env) -> i128 {
        effective_spent(&env)
    }

    /// Budget left in the current window.
    pub fn remaining(env: Env) -> i128 {
        limit(&env).saturating_sub(effective_spent(&env))
    }

    /// Who the guard may pay.
    pub fn recipients(env: Env) -> Vec<Address> {
        allowlist(&env)
    }
}

/// Which authorisation the guard holds for the transfer it is about to make.
#[derive(Copy, Clone)]
enum Source {
    /// The owner signed this invocation: pay straight from the owner.
    Owner,
    /// The agent signed: pay out of the owner's standing allowance to the guard.
    Allowance,
}

/// The checks and the transfer every spend path shares: amount, allowlist, the
/// rolling daily budget, then the token transfer and the `Spend` event. Both
/// `pay` and `pay_as_agent` funnel through here so an authorisation path can
/// never skip a guard rail the other one applies.
fn spend(
    env: &Env,
    owner: &Address,
    to: Address,
    amount: i128,
    source: Source,
) -> Result<i128, Error> {
    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }
    if !is_allowed(env, &to) {
        return Err(Error::RecipientNotAllowed);
    }

    let used = roll_window(env);
    let cap = limit(env);
    if used.saturating_add(amount) > cap {
        return Err(Error::OverDailyLimit);
    }

    let token_address: Address = env
        .storage()
        .instance()
        .get(&DataKey::Token)
        .ok_or(Error::NotInitialized)?;
    let token = token::Client::new(env, &token_address);
    match source {
        Source::Owner => token.transfer(owner, &to, &amount),
        Source::Allowance => token.transfer_from(
            &env.current_contract_address(),
            owner,
            &to,
            &amount,
        ),
    }

    let total = used.saturating_add(amount);
    env.storage().instance().set(&DataKey::Spent, &total);
    Spend {
        to,
        amount,
        total,
    }
    .publish(env);
    Ok(total)
}

mod test;
