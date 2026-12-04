use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{
    prelude::*, solana_program::program_pack::Pack, AccountDeserialize, InstructionData,
    ToAccountMetas,
};
use anchor_spl::token::spl_token as spl_token_interface;
use base64::{engine::general_purpose::STANDARD, Engine};
use litesvm::{types::TransactionResult, LiteSVM};
use sha2::{Digest, Sha256};
use solana_account::Account as SolanaAccount;
use solana_keypair::Keypair;
use solana_signer::Signer as _;
use solana_transaction::Transaction;
use spl_token_interface::state::{Account as TokenAccount, AccountState, Mint};
use std::path::PathBuf;

use crate::{accounts, instruction, lut, percolator, Market, MarketError, Outcome, ID, USDC_MINT};

const TOKEN: Pubkey = spl_token_interface::ID;
const SYSTEM: Pubkey = Pubkey::new_from_array([0; 32]);
const AMOUNT: u64 = 10_000_000;
const L: u64 = 1_000_000_000;
const DURATION: u64 = 48;
const THRESHOLD: i128 = 42;

struct World {
    svm: LiteSVM,
    maker: Keypair,
    trader: Keypair,
    seed: Keypair,
    source: Pubkey,
    market: Pubkey,
    yes: Pubkey,
    no: Pubkey,
    usdc: Pubkey,
    maker_usdc: Pubkey,
    trader_yes: Pubkey,
    trader_no: Pubkey,
    pool_yes: Pubkey,
    pool_no: Pubkey,
    vault: Pubkey,
    slot: u64,
}

fn pda(prefix: &[u8], market: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[prefix, market.as_ref()], &ID).0
}

fn ix(accounts: impl ToAccountMetas, instruction: impl InstructionData) -> Instruction {
    Instruction {
        program_id: ID,
        accounts: accounts.to_account_metas(None),
        data: instruction.data(),
    }
}

fn account(owner: Pubkey, data: Vec<u8>) -> SolanaAccount {
    SolanaAccount {
        lamports: 3_000_000,
        data,
        owner,
        executable: false,
        rent_epoch: u64::MAX,
    }
}

fn pack<T: Pack>(value: T) -> Vec<u8> {
    let mut buffer = vec![0; T::LEN];
    T::pack(value, &mut buffer).expect("pack fixture");
    buffer
}

fn token(owner: Pubkey, mint: Pubkey, amount: u64) -> SolanaAccount {
    account(
        TOKEN,
        pack(TokenAccount {
            owner,
            mint,
            amount,
            state: AccountState::Initialized,
            ..TokenAccount::default()
        }),
    )
}

fn assert_error(result: TransactionResult, code: MarketError) {
    let result = result.expect_err("instruction should fail");
    let expected = 6000 + code as u32;
    assert!(
        result
            .meta
            .logs
            .iter()
            .any(|log| log.contains(&format!("Error Number: {expected}."))),
        "wanted {expected}, got {result:?}"
    );
}

impl World {
    fn new() -> Self {
        let path = std::env::var_os("HEDGEPERP_SBF")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("CARGO_TARGET_DIR")
                    .map(|dir| PathBuf::from(dir).join("deploy/hedgeperp.so"))
                    .filter(|path| path.exists())
            })
            .unwrap_or_else(|| {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/hedgeperp.so")
            });
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(ID, &path)
            .unwrap_or_else(|err| panic!("run anchor build before cargo test ({path:?}: {err})"));
        let maker = Keypair::new();
        let trader = Keypair::new();
        let seed = Keypair::new();
        for user in [&maker, &trader] {
            svm.airdrop(&user.pubkey(), 1_000_000_000)
                .expect("fee/rent budget");
        }
        let source = percolator::BTC_USD;
        let wallet_fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/mainnet-btc-r4.json"))
                .expect("finalized RPC snapshot");
        assert_eq!(wallet_fixture["address"], source.to_string());
        assert_eq!(
            wallet_fixture["genesisHash"],
            "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
        );
        let raw = &wallet_fixture["account"];
        let data = STANDARD
            .decode(raw["data"][0].as_str().expect("base64 market"))
            .expect("decode account bytes");
        assert_eq!(
            wallet_fixture["sha256"],
            format!("{:x}", Sha256::digest(&data))
        );
        let slot = wallet_fixture["contextSlot"]
            .as_u64()
            .expect("finalized slot");
        assert_eq!(
            percolator::SourceMarket::decode(&data)
                .expect("BTC layout")
                .id,
            1
        );
        assert!(
            percolator::SourceMarket::decode(&data)
                .expect("BTC layout")
                .last_oracle_slot
                <= slot
        );
        let owner = raw["owner"]
            .as_str()
            .expect("account owner")
            .parse::<Pubkey>()
            .expect("valid owner");
        assert_eq!(owner, percolator::PERCOLATOR_PROGRAM_ID);
        svm.set_account(
            source,
            SolanaAccount {
                lamports: raw["lamports"].as_u64().expect("lamports"),
                data,
                owner,
                executable: raw["executable"].as_bool().expect("executable"),
                rent_epoch: raw["rentEpoch"].as_u64().expect("rent epoch"),
            },
        )
        .expect("clone live account");
        svm.warp_to_slot(slot);

        let market = Pubkey::find_program_address(
            &[b"market", source.as_ref(), seed.pubkey().as_ref()],
            &ID,
        )
        .0;
        let yes = pda(b"yes", &market);
        let no = pda(b"no", &market);
        let pool_yes = pda(b"pool_yes", &market);
        let pool_no = pda(b"pool_no", &market);
        let vault = pda(b"vault", &market);
        let usdc = Keypair::new().pubkey();
        let maker_usdc = Keypair::new().pubkey();
        svm.set_account(
            USDC_MINT,
            account(
                TOKEN,
                pack(Mint {
                    is_initialized: true,
                    decimals: 6,
                    supply: 10_000_000_000,
                    ..Mint::default()
                }),
            ),
        )
        .expect("mock USDC mint");
        svm.set_account(usdc, token(trader.pubkey(), USDC_MINT, 1_000_000_000))
            .expect("trader USDC");
        svm.set_account(maker_usdc, token(maker.pubkey(), USDC_MINT, 9_000_000_000))
            .expect("maker USDC");

        Self {
            svm,
            maker,
            trader,
            seed,
            source,
            market,
            yes,
            no,
            usdc,
            maker_usdc,
            trader_yes: Keypair::new().pubkey(),
            trader_no: Keypair::new().pubkey(),
            pool_yes,
            pool_no,
            vault,
            slot,
        }
    }

    fn send(&mut self, instruction: Instruction, create: bool) -> TransactionResult {
        self.send_all(&[instruction], create)
    }

    fn send_all(&mut self, instructions: &[Instruction], create: bool) -> TransactionResult {
        self.svm.expire_blockhash();
        let signers = if create {
            vec![&self.maker, &self.seed]
        } else {
            vec![&self.trader]
        };
        let tx = Transaction::new_signed_with_payer(
            instructions,
            Some(&signers[0].pubkey()),
            &signers,
            self.svm.latest_blockhash(),
        );
        self.svm.send_transaction(tx)
    }

    fn create(&mut self, duration_slots: u64, liquidity_l: u64) -> TransactionResult {
        self.send(
            ix(
                accounts::CreateMarket {
                    creator: self.maker.pubkey(),
                    market_seed: self.seed.pubkey(),
                    perp_market: self.source,
                    market: self.market,
                    usdc_mint: USDC_MINT,
                    creator_usdc: self.maker_usdc,
                    vault: self.vault,
                    yes_mint: self.yes,
                    no_mint: self.no,
                    pool_yes: self.pool_yes,
                    pool_no: self.pool_no,
                    token_program: TOKEN,
                    system_program: SYSTEM,
                },
                instruction::CreateMarket {
                    duration_slots,
                    threshold_k_delta: THRESHOLD,
                    liquidity_l,
                },
            ),
            true,
        )
    }

    fn create_with_trader(&mut self) {
        self.create(DURATION, L)
            .expect("create market from cloned BTC account");
        for (address, mint) in [(self.trader_yes, self.yes), (self.trader_no, self.no)] {
            self.svm
                .set_account(address, token(self.trader.pubkey(), mint, 0))
                .expect("empty user token account");
        }
    }

    fn market(&self) -> Market {
        let account = self.svm.get_account(&self.market).expect("HedgePerp market");
        Market::try_deserialize(&mut account.data.as_slice()).expect("decode HedgePerp market")
    }

    fn source_account(&self) -> SolanaAccount {
        self.svm
            .get_account(&self.source)
            .expect("cloned Percolator market")
    }

    fn observation(&mut self, k: u64, slot: u64) {
        let mut account = self.source_account();
        for (offset, number) in [
            (percolator::offset::K_LONG, k),
            (percolator::offset::LAST_ORACLE_SLOT, slot),
        ] {
            account.data[offset..offset + 8].copy_from_slice(&number.to_le_bytes());
        }
        self.svm
            .set_account(self.source, account)
            .expect("inject source update");
    }

    fn token(&self, address: Pubkey) -> TokenAccount {
        TokenAccount::unpack(&self.svm.get_account(&address).expect("token account").data)
            .expect("unpack token")
    }

    fn supply(&self, mint: Pubkey) -> u64 {
        Mint::unpack(&self.svm.get_account(&mint).expect("outcome mint").data)
            .expect("unpack mint")
            .supply
    }

    fn complete_set(&self) -> accounts::CompleteSet {
        accounts::CompleteSet {
            user: self.trader.pubkey(),
            market: self.market,
            vault: self.vault,
            yes_mint: self.yes,
            no_mint: self.no,
            user_usdc: self.usdc,
            user_yes: self.trader_yes,
            user_no: self.trader_no,
            token_program: TOKEN,
        }
    }

    fn mint(&mut self, amount: u64) -> TransactionResult {
        self.send(
            ix(self.complete_set(), instruction::MintCompleteSet { amount }),
            false,
        )
    }

    fn redeem(&mut self, amount: u64) -> TransactionResult {
        self.send(
            ix(
                self.complete_set(),
                instruction::RedeemCompleteSet { amount },
            ),
            false,
        )
    }

    fn swap_ix(&self, buy_yes: bool, input: u64, minimum: u64, x: u64, y: u64) -> Instruction {
        ix(
            accounts::Swap {
                user: self.trader.pubkey(),
                market: self.market,
                pool_yes: self.pool_yes,
                pool_no: self.pool_no,
                user_yes: self.trader_yes,
                user_no: self.trader_no,
                token_program: TOKEN,
            },
            instruction::SwapPmAmm {
                buy_yes,
                amount_in: input,
                min_amount_out: minimum,
                expected_new_x: x,
                expected_new_y: y,
            },
        )
    }

    fn swap(
        &mut self,
        buy_yes: bool,
        input: u64,
        minimum: u64,
        x: u64,
        y: u64,
    ) -> TransactionResult {
        self.send(self.swap_ix(buy_yes, input, minimum, x, y), false)
    }

    fn quote(&self, buy_yes: bool, input: u64) -> (u64, u64, u64) {
        let m = self.market();
        let (mut lo, mut hi) = (0, if buy_yes { m.x } else { m.y });
        let reserves = |out| {
            if buy_yes {
                (m.x - out, m.y + input)
            } else {
                (m.x + input, m.y - out)
            }
        };
        while lo < hi {
            let mid = lo + (hi - lo).div_ceil(2);
            let (x, y) = reserves(mid);
            if lut::verify_swap(m.x, m.y, x, y, m.liquidity_l).is_ok() {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        let (x, y) = reserves(lo);
        (x, y, lo)
    }

    fn settle(&mut self) -> TransactionResult {
        let instruction = ix(
            accounts::Settle {
                market: self.market,
                perp_market: self.source,
                pool_yes: self.pool_yes,
                pool_no: self.pool_no,
                token_program: TOKEN,
            },
            instruction::Settle {},
        );
        assert!(instruction.accounts.iter().all(|meta| !meta.is_signer));
        self.send(instruction, false)
    }

    fn claim(&mut self, yes: bool, amount: u64) -> TransactionResult {
        self.send(
            ix(
                accounts::Claim {
                    user: self.trader.pubkey(),
                    market: self.market,
                    vault: self.vault,
                    user_usdc: self.usdc,
                    winning_mint: if yes { self.yes } else { self.no },
                    user_winner: if yes { self.trader_yes } else { self.trader_no },
                    token_program: TOKEN,
                },
                instruction::ClaimWinnings { amount },
            ),
            false,
        )
    }
}

fn full_path(yes: bool) {
    let mut w = World::new();
    let source =
        percolator::SourceMarket::decode(&w.source_account().data).expect("original snapshot");
    w.create_with_trader();
    let market = w.market();
    let reserve = lut::seed_amount(L).expect("seed reserve");
    assert_eq!(
        (market.x, market.y, w.token(w.vault).amount),
        (reserve, reserve, reserve)
    );
    assert_eq!(
        (
            market.start_k_long,
            market.start_mark_price,
            market.start_slot
        ),
        (source.k_long, source.mark_price, w.slot)
    );
    assert_eq!(market.end_slot, w.slot + DURATION);
    w.mint(AMOUNT * 3).expect("mint both sides");
    for buy_yes in [true, false] {
        let (x, y, output) = w.quote(buy_yes, AMOUNT);
        let result = w
            .swap(buy_yes, AMOUNT, output, x, y)
            .expect("swap accepted");
        assert!(output > 0);
        assert_eq!(
            (w.token(w.pool_yes).amount, w.token(w.pool_no).amount),
            (x, y)
        );
        eprintln!(
            "{} swap consumed {} CU",
            if buy_yes { "YES" } else { "NO" },
            result.compute_units_consumed
        );
    }
    w.redeem(AMOUNT).expect("redeem a complete set");
    assert_eq!(w.token(w.vault).amount, reserve + 2 * AMOUNT);
    assert_eq!(w.supply(w.yes), w.token(w.vault).amount);
    assert_eq!(w.supply(w.no), w.token(w.vault).amount);

    w.svm.warp_to_slot(market.end_slot);
    let end_k = if yes {
        market.start_k_long + 42
    } else {
        market.start_k_long - 42
    };
    w.observation(end_k, market.end_slot);
    w.settle().expect("trader pays fees, no instruction signer");
    assert_eq!(
        w.market().outcome,
        if yes { Outcome::Yes } else { Outcome::No }
    );
    assert_eq!(w.market().end_k_long, end_k);
    assert_eq!(w.token(w.pool_yes).owner, w.maker.pubkey());
    assert_eq!(w.token(w.pool_no).owner, w.maker.pubkey());
    let before = w.token(w.usdc).amount;
    w.claim(yes, AMOUNT).expect("claim exact USDC payout");
    assert_eq!(w.token(w.usdc).amount, before + AMOUNT);
    assert_eq!(w.token(w.vault).amount, reserve + AMOUNT);
    assert_eq!(w.supply(if yes { w.yes } else { w.no }), reserve + AMOUNT);
}

#[test]
fn live_mainnet_btc_clone_settles_yes_at_threshold_with_full_trade_path() {
    full_path(true);
}

#[test]
fn live_mainnet_btc_clone_settles_no_on_negative_delta_with_full_trade_path() {
    full_path(false);
}

#[test]
fn rejects_fake_owner_bad_size_and_bad_magic() {
    let mut w = World::new();
    let original = w.source_account();
    let mut malformed = original.clone();
    malformed.owner = SYSTEM;
    malformed.data.clear();
    w.svm.set_account(w.source, malformed).expect("fake owner");
    assert_error(w.create(DURATION, L), MarketError::SourceOwner);
    let mut malformed = original.clone();
    malformed.data.pop();
    w.svm
        .set_account(w.source, malformed)
        .expect("short account");
    assert_error(w.create(DURATION, L), MarketError::SourceSize);
    let mut malformed = original.clone();
    malformed.data[0] = 0;
    w.svm.set_account(w.source, malformed).expect("bad magic");
    assert_error(w.create(DURATION, L), MarketError::SourceMagic);
    assert!(w.svm.get_account(&w.market).is_none());
}

#[test]
fn rejects_early_stale_double_settle_and_losing_claim() {
    let mut w = World::new();
    w.create_with_trader();
    w.mint(AMOUNT).expect("mint");
    assert_error(w.claim(true, 1), MarketError::Unsettled);
    assert_error(w.settle(), MarketError::Early);
    let m = w.market();
    w.svm.warp_to_slot(m.end_slot);
    assert_error(w.settle(), MarketError::Stale);
    assert_error(w.mint(1), MarketError::TradingClosed);
    w.observation(m.start_k_long, m.end_slot);
    w.settle().expect("settle NO");
    w.observation(u64::MAX, m.end_slot);
    assert_error(w.settle(), MarketError::AlreadySettled);
    assert_eq!(w.market().outcome, Outcome::No);
    assert_error(w.claim(true, 1), MarketError::LosingSide);
    assert_eq!(w.token(w.trader_yes).amount, AMOUNT);
}

#[test]
fn rejects_invalid_quotes_zero_amounts_and_arithmetic_overflow_atomically() {
    let mut w = World::new();
    assert_error(w.create(0, L), MarketError::ZeroAmount);
    assert_error(w.create(DURATION, 0), MarketError::ZeroAmount);
    assert_error(w.create(u64::MAX, L), MarketError::Arithmetic);
    w.create_with_trader();
    assert_error(w.mint(0), MarketError::ZeroAmount);
    assert_error(w.redeem(0), MarketError::ZeroAmount);
    assert_error(w.claim(true, 0), MarketError::ZeroAmount);
    w.mint(AMOUNT).expect("mint");
    let m = w.market();
    let (x, y, output) = w.quote(true, AMOUNT);
    assert_error(w.swap(true, 0, 0, x, y), MarketError::ZeroAmount);
    assert_error(w.swap(true, u64::MAX, 1, x, y), MarketError::Arithmetic);
    assert_error(w.swap(true, AMOUNT, 1, x, y + 1), MarketError::Conservation);
    assert_error(
        w.swap(true, AMOUNT, output + 1, x, y),
        MarketError::Slippage,
    );
    assert_error(w.swap(true, AMOUNT, 1, x - 1, y), MarketError::Invariant);
    assert_eq!((w.market().x, w.market().y), (m.x, m.y));
    assert_eq!(
        (w.token(w.trader_yes).amount, w.token(w.trader_no).amount),
        (AMOUNT, AMOUNT)
    );
}

#[test]
fn round_trip_cannot_return_the_original_input() {
    let mut w = World::new();
    w.create_with_trader();
    w.mint(AMOUNT).expect("mint");
    let (x, y, yes) = w.quote(true, AMOUNT);
    w.swap(true, AMOUNT, yes, x, y).expect("buy YES");
    let (x, y, no) = w.quote(false, yes);
    assert!(no < AMOUNT);
    w.swap(false, yes, no, x, y).expect("sell same YES");
    assert_eq!(w.token(w.trader_yes).amount, AMOUNT);
    assert_eq!(w.token(w.trader_no).amount, no);
}

#[test]
fn collateral_buy_is_one_atomic_transaction() {
    let mut w = World::new();
    w.create_with_trader();
    let before = w.token(w.usdc).amount;
    let vault_before = w.token(w.vault).amount;
    let (x, y, output) = w.quote(true, AMOUNT);
    let mint = ix(
        w.complete_set(),
        instruction::MintCompleteSet { amount: AMOUNT },
    );
    let bad_swap = w.swap_ix(true, AMOUNT, output + 1, x, y);
    let good_swap = w.swap_ix(true, AMOUNT, output, x, y);
    assert_error(
        w.send_all(&[mint.clone(), bad_swap], false),
        MarketError::Slippage,
    );
    assert_eq!(w.token(w.usdc).amount, before);
    assert_eq!(w.token(w.vault).amount, vault_before);
    assert_eq!(w.token(w.trader_yes).amount, 0);
    assert_eq!(w.token(w.trader_no).amount, 0);

    w.send_all(&[mint, good_swap], false)
        .expect("one USDC-to-YES transaction");
    assert_eq!(w.token(w.usdc).amount, before - AMOUNT);
    assert_eq!(w.token(w.trader_yes).amount, AMOUNT + output);
    assert_eq!(w.token(w.trader_no).amount, 0);
    assert_eq!(
        (w.token(w.pool_yes).amount, w.token(w.pool_no).amount),
        (x, y)
    );
}
