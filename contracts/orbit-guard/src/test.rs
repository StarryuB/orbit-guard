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
