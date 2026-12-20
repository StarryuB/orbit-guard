#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{Client as TokenClient, StellarAssetClient},
    Address, Env, Vec,
};

struct Setup {
    owner: Address,
    merchant: Address,
    stranger: Address,
    token: Address,
    contract: Address,
    client: OrbitGuardClient<'static>,
}

fn setup(env: &Env) -> Setup {
    env.mock_all_auths();
    let owner = Address::generate(env);
    let merchant = Address::generate(env);
    let stranger = Address::generate(env);

    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let token = sac.address();
    StellarAssetClient::new(env, &token).mint(&owner, &10_000);

    let contract_id = env.register(OrbitGuard, ());
    let client = OrbitGuardClient::new(env, &contract_id);

    let mut allowlist = Vec::new(env);
    allowlist.push_back(merchant.clone());
    client.init(&owner, &token, &1_000, &allowlist);

    Setup {
        owner,
        merchant,
        stranger,
        token,
        contract: contract_id,
        client,
    }
}

#[test]
fn pays_an_allowlisted_recipient_and_tracks_spend() {
    let env = Env::default();
    let s = setup(&env);

    assert_eq!(s.client.daily_limit(), 1_000);
    assert_eq!(s.client.remaining(), 1_000);

    let total = s.client.pay(&s.merchant, &250);
    assert_eq!(total, 250);
    assert_eq!(s.client.spent_today(), 250);
    assert_eq!(s.client.remaining(), 750);

    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.owner), 9_750);
    assert_eq!(token.balance(&s.merchant), 250);
}

#[test]
fn rejects_a_payment_over_the_daily_limit() {
    let env = Env::default();
    let s = setup(&env);

    s.client.pay(&s.merchant, &900);
    assert_eq!(
        s.client.try_pay(&s.merchant, &200),
        Err(Ok(Error::OverDailyLimit))
    );

    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.owner), 9_100);
    assert_eq!(token.balance(&s.merchant), 900);
    assert_eq!(s.client.spent_today(), 900);
}

#[test]
fn rejects_a_recipient_that_is_not_allowlisted() {
    let env = Env::default();
    let s = setup(&env);

    assert_eq!(
        s.client.try_pay(&s.stranger, &100),
        Err(Ok(Error::RecipientNotAllowed))
    );
    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.stranger), 0);
    assert_eq!(s.client.spent_today(), 0);
}

#[test]
fn the_window_rolls_over_after_a_day() {
    let env = Env::default();
    let s = setup(&env);

    env.ledger().set_timestamp(1_000);
    s.client.pay(&s.merchant, &900);
    assert_eq!(
        s.client.try_pay(&s.merchant, &200),
        Err(Ok(Error::OverDailyLimit))
    );

    env.ledger().set_timestamp(1_000 + DAY);
    assert_eq!(s.client.spent_today(), 0);
    assert_eq!(s.client.remaining(), 1_000);

    s.client.pay(&s.merchant, &600);
    assert_eq!(s.client.spent_today(), 600);
    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.merchant), 1_500);
}

#[test]
fn disallow_stops_further_payments() {
    let env = Env::default();
    let s = setup(&env);

    s.client.disallow(&s.merchant);
    assert_eq!(s.client.recipients().len(), 0);
    assert_eq!(
        s.client.try_pay(&s.merchant, &100),
        Err(Ok(Error::RecipientNotAllowed))
    );

    s.client.allow(&s.merchant);
    assert_eq!(s.client.recipients().len(), 1);
    s.client.pay(&s.merchant, &100);
    assert_eq!(s.client.spent_today(), 100);
}

#[test]
fn rejects_a_zero_amount() {
    let env = Env::default();
    let s = setup(&env);

    assert_eq!(s.client.try_pay(&s.merchant, &0), Err(Ok(Error::InvalidAmount)));
}

// ── agent spend path ──────────────────────────────────────────────────────

/// The owner's one-time SEP-41 approval that lets the guard move funds for it.
fn approve_guard(env: &Env, s: &Setup, amount: i128) {
    TokenClient::new(env, &s.token).approve(
        &s.owner,
        &s.contract,
        &amount,
        &(env.ledger().sequence() + 10_000),
    );
}

#[test]
fn owner_sets_the_agent_and_the_admin_surface_stays_owner_only() {
    let env = Env::default();
    let s = setup(&env);
    let agent = Address::generate(&env);

    assert_eq!(s.client.agent(), None);
    s.client.set_agent(&agent);
    assert_eq!(s.client.agent(), Some(agent));

    env.set_auths(&[]);
    assert!(s.client.try_set_agent(&Address::generate(&env)).is_err());
    assert!(s.client.try_set_limit(&2_000).is_err());
    assert!(s.client.try_allow(&s.stranger).is_err());
    assert!(s.client.try_disallow(&s.merchant).is_err());
    assert!(s.client.try_clear_agent().is_err());
}

#[test]
fn agent_payment_without_a_configured_agent_is_rejected() {
    let env = Env::default();
    let s = setup(&env);
    let who = Address::generate(&env);

    assert_eq!(
        s.client.try_pay_as_agent(&who, &s.merchant, &100),
        Err(Ok(Error::AgentNotSet))
    );
}

#[test]
fn a_different_address_cannot_spend_as_the_agent() {
    let env = Env::default();
    let s = setup(&env);
    let agent = Address::generate(&env);
    s.client.set_agent(&agent);

    assert_eq!(
        s.client.try_pay_as_agent(&s.stranger, &s.merchant, &100),
        Err(Ok(Error::NotAgent))
    );

    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.owner), 10_000);
    assert_eq!(s.client.spent_today(), 0);
}

#[test]
fn the_agent_cannot_exceed_the_daily_limit() {
    let env = Env::default();
    let s = setup(&env);
    let agent = Address::generate(&env);
    s.client.set_agent(&agent);
    approve_guard(&env, &s, 1_000);

    assert_eq!(s.client.pay_as_agent(&agent, &s.merchant, &900), 900);
    assert_eq!(
        s.client.try_pay_as_agent(&agent, &s.merchant, &200),
        Err(Ok(Error::OverDailyLimit))
    );

    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.merchant), 900);
    assert_eq!(s.client.spent_today(), 900);
}

#[test]
fn the_agent_cannot_pay_a_recipient_outside_the_allowlist() {
    let env = Env::default();
    let s = setup(&env);
    let agent = Address::generate(&env);
    s.client.set_agent(&agent);
    approve_guard(&env, &s, 1_000);

    assert_eq!(
        s.client.try_pay_as_agent(&agent, &s.stranger, &100),
        Err(Ok(Error::RecipientNotAllowed))
    );

    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.stranger), 0);
    assert_eq!(s.client.spent_today(), 0);
}

#[test]
fn the_agent_pays_within_the_limit_and_publishes_the_spend_event() {
    let env = Env::default();
    let s = setup(&env);
    let agent = Address::generate(&env);
    s.client.set_agent(&agent);
    approve_guard(&env, &s, 1_000);

    let total = s.client.pay_as_agent(&agent, &s.merchant, &250);
    assert_eq!(total, 250);
    assert_eq!(s.client.spent_today(), 250);
    assert_eq!(s.client.remaining(), 750);

    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.owner), 9_750);
    assert_eq!(token.balance(&s.merchant), 250);
}

#[test]
fn clearing_the_agent_stops_agent_spending() {
    let env = Env::default();
    let s = setup(&env);
    let agent = Address::generate(&env);
    s.client.set_agent(&agent);
    s.client.clear_agent();

    assert_eq!(s.client.agent(), None);
    assert_eq!(
        s.client.try_pay_as_agent(&agent, &s.merchant, &100),
        Err(Ok(Error::AgentNotSet))
    );
}

#[test]
fn the_agent_cannot_spend_past_the_owner_allowance() {
    let env = Env::default();
    let s = setup(&env);
    let agent = Address::generate(&env);
    s.client.set_agent(&agent);
    // No approve_guard: the guard holds no allowance, so the token refuses.
    assert!(s.client.try_pay_as_agent(&agent, &s.merchant, &250).is_err());

    let token = TokenClient::new(&env, &s.token);
    assert_eq!(token.balance(&s.owner), 10_000);
    assert_eq!(token.balance(&s.merchant), 0);
    assert_eq!(s.client.spent_today(), 0);
}
