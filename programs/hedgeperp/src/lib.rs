use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, SetAuthority, Token, TokenAccount, Transfer};

mod gaussian_table;
pub mod lut;
pub mod percolator;

#[cfg(all(test, not(feature = "devnet"), not(feature = "idl-build")))]
mod litesvm_e2e {
    include!("../tests/litesvm_e2e.rs");
}

declare_id!("Ee9rRXtz4cbAELgBQsgV2brnS4o66WQSYuEiZ9jV9zzW");

pub const MAINNET_USDC: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
pub const DEVNET_USDC: Pubkey = pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
pub const USDC_MINT: Pubkey = if cfg!(feature = "devnet") {
    DEVNET_USDC
} else {
    MAINNET_USDC
};
pub const DECIMALS: u8 = 6;

#[program]
pub mod hedgeperp {
    use super::*;

    pub fn create_market(
        ctx: Context<CreateMarket>,
        duration_slots: u64,
        threshold_k_delta: i128,
        liquidity_l: u64,
    ) -> Result<()> {
        nonzero(duration_slots)?;
        nonzero(liquidity_l)?;
        let accounts = ctx.accounts;
        let source = percolator::SourceMarket::from_account(&accounts.perp_market)?;
        let start_slot = Clock::get()?.slot;
        let end_slot = start_slot
            .checked_add(duration_slots)
            .ok_or(MarketError::Arithmetic)?;
        let reserve = lut::seed_amount(liquidity_l)?;

        accounts.market.set_inner(Market {
            perp_market: accounts.perp_market.key(),
            creator: accounts.creator.key(),
            market_seed: accounts.market_seed.key(),
            start_k_long: source.k_long,
            start_mark_price: source.mark_price,
            start_slot,
            end_slot,
            threshold_k_delta,
            liquidity_l,
            x: reserve,
            y: reserve,
            outcome: Outcome::Open,
            end_k_long: 0,
            end_oracle_slot: 0,
            bump: ctx.bumps.market,
        });

        let token = accounts.token_program.key();
        let authority = accounts.market.to_account_info();
        let seeds = accounts.market.signer_seeds();
        transfer(
            token,
            accounts.creator_usdc.to_account_info(),
            accounts.vault.to_account_info(),
            accounts.creator.to_account_info(),
            &[],
            reserve,
        )?;
        mint(
            token,
            accounts.yes_mint.to_account_info(),
            accounts.pool_yes.to_account_info(),
            authority.clone(),
            &[&seeds],
            reserve,
        )?;
        mint(
            token,
            accounts.no_mint.to_account_info(),
            accounts.pool_no.to_account_info(),
            authority,
            &[&seeds],
            reserve,
        )
    }

    pub fn mint_complete_set(ctx: Context<CompleteSet>, amount: u64) -> Result<()> {
        nonzero(amount)?;
        let accounts = ctx.accounts;
        accounts.market.require_trading()?;
        let token = accounts.token_program.key();
        let authority = accounts.market.to_account_info();
        let seeds = accounts.market.signer_seeds();

        transfer(
            token,
            accounts.user_usdc.to_account_info(),
            accounts.vault.to_account_info(),
            accounts.user.to_account_info(),
            &[],
            amount,
        )?;
        mint(
            token,
            accounts.yes_mint.to_account_info(),
            accounts.user_yes.to_account_info(),
            authority.clone(),
            &[&seeds],
            amount,
        )?;
        mint(
            token,
            accounts.no_mint.to_account_info(),
            accounts.user_no.to_account_info(),
            authority,
            &[&seeds],
            amount,
        )
    }

    pub fn redeem_complete_set(ctx: Context<CompleteSet>, amount: u64) -> Result<()> {
        nonzero(amount)?;
        let accounts = ctx.accounts;
        let token = accounts.token_program.key();
        let user = accounts.user.to_account_info();
        let seeds = accounts.market.signer_seeds();

        burn(
            token,
            accounts.yes_mint.to_account_info(),
            accounts.user_yes.to_account_info(),
            user.clone(),
            amount,
        )?;
        burn(
            token,
            accounts.no_mint.to_account_info(),
            accounts.user_no.to_account_info(),
            user,
            amount,
        )?;
        transfer(
            token,
            accounts.vault.to_account_info(),
            accounts.user_usdc.to_account_info(),
            accounts.market.to_account_info(),
            &[&seeds],
            amount,
        )
    }

    pub fn swap_pm_amm(
        ctx: Context<Swap>,
        buy_yes: bool,
        amount_in: u64,
        min_amount_out: u64,
        expected_new_x: u64,
        expected_new_y: u64,
    ) -> Result<()> {
        nonzero(amount_in)?;
        let accounts = ctx.accounts;
        let market = &mut accounts.market;
        market.require_trading()?;
        let (pool_in, pool_out, user_in, user_out, old_in, new_in, old_out, new_out) = if buy_yes {
            (
                &accounts.pool_no,
                &accounts.pool_yes,
                &accounts.user_no,
                &accounts.user_yes,
                market.y,
                expected_new_y,
                market.x,
                expected_new_x,
            )
        } else {
            (
                &accounts.pool_yes,
                &accounts.pool_no,
                &accounts.user_yes,
                &accounts.user_no,
                market.x,
                expected_new_x,
                market.y,
                expected_new_y,
            )
        };
        let funded = old_in
            .checked_add(amount_in)
            .ok_or(MarketError::Arithmetic)?;
        require_eq!(new_in, funded, MarketError::Conservation);
        let amount_out = old_out
            .checked_sub(new_out)
            .ok_or(MarketError::Conservation)?;
        nonzero(amount_out)?;
        require!(amount_out >= min_amount_out, MarketError::Slippage);
        lut::verify_swap(
            market.x,
            market.y,
            expected_new_x,
            expected_new_y,
            market.liquidity_l,
        )?;

        let token = accounts.token_program.key();
        transfer(
            token,
            user_in.to_account_info(),
            pool_in.to_account_info(),
            accounts.user.to_account_info(),
            &[],
            amount_in,
        )?;
        let seeds = market.signer_seeds();
        transfer(
            token,
            pool_out.to_account_info(),
            user_out.to_account_info(),
            market.to_account_info(),
            &[&seeds],
            amount_out,
        )?;
        market.x = expected_new_x;
        market.y = expected_new_y;
        Ok(())
    }

    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let accounts = ctx.accounts;
        let market = &mut accounts.market;
        require!(market.outcome == Outcome::Open, MarketError::AlreadySettled);
        require!(Clock::get()?.slot >= market.end_slot, MarketError::Early);
        let source = percolator::SourceMarket::from_account(&accounts.perp_market)?;
        require!(
            source.last_oracle_slot >= market.end_slot,
            MarketError::Stale
        );

        let delta = funding_delta(market.start_k_long, source.k_long)?;
        market.outcome = if delta >= market.threshold_k_delta {
            Outcome::Yes
        } else {
            Outcome::No
        };
        market.end_k_long = source.k_long;
        market.end_oracle_slot = source.last_oracle_slot;

        // Once swaps close permanently, release only the seed provider's outcome
        // inventory. The USDC vault and both mint authorities stay with the PDA.
        let seeds = market.signer_seeds();
        for pool in [&accounts.pool_yes, &accounts.pool_no] {
            token::set_authority(
                CpiContext::new_with_signer(
                    accounts.token_program.key(),
                    SetAuthority {
                        current_authority: market.to_account_info(),
                        account_or_mint: pool.to_account_info(),
                    },
                    &[&seeds],
                ),
                token::spl_token::instruction::AuthorityType::AccountOwner,
                Some(market.creator),
            )?;
        }
        Ok(())
    }

    pub fn claim_winnings(ctx: Context<Claim>, amount: u64) -> Result<()> {
        nonzero(amount)?;
        let accounts = ctx.accounts;
        let market = &accounts.market;
        let winning_seed: &[u8] = match market.outcome {
            Outcome::Open => return err!(MarketError::Unsettled),
            Outcome::Yes => b"yes",
            Outcome::No => b"no",
        };
        let (winner, _) = Pubkey::find_program_address(&[winning_seed, market.key().as_ref()], &ID);
        require_keys_eq!(accounts.winning_mint.key(), winner, MarketError::LosingSide);
        let token = accounts.token_program.key();
        burn(
            token,
            accounts.winning_mint.to_account_info(),
            accounts.user_winner.to_account_info(),
            accounts.user.to_account_info(),
            amount,
        )?;
        let seeds = market.signer_seeds();
        transfer(
            token,
            accounts.vault.to_account_info(),
            accounts.user_usdc.to_account_info(),
            market.to_account_info(),
            &[&seeds],
            amount,
        )
    }
}

pub fn funding_delta(start: u64, end: u64) -> Result<i128> {
    i128::from(end)
        .checked_sub(i128::from(start))
        .ok_or_else(|| error!(MarketError::Arithmetic))
}

fn nonzero(amount: u64) -> Result<()> {
    require!(amount > 0, MarketError::ZeroAmount);
    Ok(())
}

fn transfer<'info>(
    token_id: Pubkey,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    seeds: &[&[&[u8]]],
    amount: u64,
) -> Result<()> {
    token::transfer(
        CpiContext::new_with_signer(
            token_id,
            Transfer {
                from,
                to,
                authority,
            },
            seeds,
        ),
        amount,
    )
}

fn mint<'info>(
    token_id: Pubkey,
    mint: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    seeds: &[&[&[u8]]],
    amount: u64,
) -> Result<()> {
    token::mint_to(
        CpiContext::new_with_signer(
            token_id,
            MintTo {
                mint,
                to,
                authority,
            },
            seeds,
        ),
        amount,
    )
}

fn burn<'info>(
    token_id: Pubkey,
    mint: AccountInfo<'info>,
    from: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    token::burn(
        CpiContext::new(
            token_id,
            Burn {
                mint,
                from,
                authority,
            },
        ),
        amount,
    )
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub perp_market: Pubkey,
    pub creator: Pubkey,
    pub market_seed: Pubkey,
    pub start_k_long: u64,
    pub start_mark_price: u64,
    pub start_slot: u64,
    pub end_slot: u64,
    pub threshold_k_delta: i128,
    pub liquidity_l: u64,
    pub x: u64,
    pub y: u64,
    pub outcome: Outcome,
    pub end_k_long: u64,
    pub end_oracle_slot: u64,
    pub bump: u8,
}

impl Market {
    fn signer_seeds(&self) -> [&[u8]; 4] {
        [
            b"market",
            self.perp_market.as_ref(),
            self.market_seed.as_ref(),
            core::slice::from_ref(&self.bump),
        ]
    }

    fn require_trading(&self) -> Result<()> {
        require!(
            self.outcome == Outcome::Open && Clock::get()?.slot < self.end_slot,
            MarketError::TradingClosed
        );
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum Outcome {
    Open,
    Yes,
    No,
}

#[derive(Accounts)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    pub market_seed: Signer<'info>,
    /// CHECK: Parsed with the pinned owner, size, magic and source identity checks.
    pub perp_market: UncheckedAccount<'info>,
    #[account(init, payer = creator, space = 8 + Market::INIT_SPACE,
        seeds = [b"market", perp_market.key().as_ref(), market_seed.key().as_ref()], bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(address = USDC_MINT, constraint = usdc_mint.decimals == DECIMALS)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = usdc_mint, token::authority = creator)]
    pub creator_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, seeds = [b"vault", market.key().as_ref()], bump,
        token::mint = usdc_mint, token::authority = market)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, seeds = [b"yes", market.key().as_ref()], bump,
        mint::decimals = DECIMALS, mint::authority = market)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = creator, seeds = [b"no", market.key().as_ref()], bump,
        mint::decimals = DECIMALS, mint::authority = market)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = creator, seeds = [b"pool_yes", market.key().as_ref()], bump,
        token::mint = yes_mint, token::authority = market)]
    pub pool_yes: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, seeds = [b"pool_no", market.key().as_ref()], bump,
        token::mint = no_mint, token::authority = market)]
    pub pool_no: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CompleteSet<'info> {
    pub user: Signer<'info>,
    #[account(seeds = [b"market", market.perp_market.as_ref(), market.market_seed.as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"vault", market.key().as_ref()], bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"yes", market.key().as_ref()], bump)]
    pub yes_mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"no", market.key().as_ref()], bump)]
    pub no_mint: Account<'info, Mint>,
    #[account(mut, constraint = user_usdc.mint == USDC_MINT, token::authority = user)]
    pub user_usdc: Account<'info, TokenAccount>,
    #[account(mut, token::mint = yes_mint, token::authority = user)]
    pub user_yes: Account<'info, TokenAccount>,
    #[account(mut, token::mint = no_mint, token::authority = user)]
    pub user_no: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Swap<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [b"market", market.perp_market.as_ref(), market.market_seed.as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"pool_yes", market.key().as_ref()], bump)]
    pub pool_yes: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"pool_no", market.key().as_ref()], bump)]
    pub pool_no: Account<'info, TokenAccount>,
    #[account(mut, constraint = user_yes.mint == pool_yes.mint, token::authority = user)]
    pub user_yes: Account<'info, TokenAccount>,
    #[account(mut, constraint = user_no.mint == pool_no.mint, token::authority = user)]
    pub user_no: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, seeds = [b"market", market.perp_market.as_ref(), market.market_seed.as_ref()], bump = market.bump,
        has_one = perp_market @ MarketError::SourceMarket)]
    pub market: Account<'info, Market>,
    /// CHECK: Bound to the market at creation. Reparsed and validated during settlement.
    pub perp_market: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"pool_yes", market.key().as_ref()], bump)]
    pub pool_yes: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"pool_no", market.key().as_ref()], bump)]
    pub pool_no: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    pub user: Signer<'info>,
    #[account(seeds = [b"market", market.perp_market.as_ref(), market.market_seed.as_ref()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"vault", market.key().as_ref()], bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut)]
    pub winning_mint: Account<'info, Mint>,
    #[account(mut, token::mint = winning_mint, token::authority = user)]
    pub user_winner: Account<'info, TokenAccount>,
    #[account(mut, constraint = user_usdc.mint == USDC_MINT, token::authority = user)]
    pub user_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[error_code]
pub enum MarketError {
    #[msg("Wrong Percolator account owner")]
    SourceOwner,
    #[msg("Wrong Percolator market size")]
    SourceSize,
    #[msg("Wrong Percolator market magic")]
    SourceMagic,
    #[msg("Wrong Percolator source market")]
    SourceMarket,
    #[msg("Integer arithmetic overflow")]
    Arithmetic,
    #[msg("Amount, duration and liquidity must be positive")]
    ZeroAmount,
    #[msg("Trading has closed")]
    TradingClosed,
    #[msg("Quote does not conserve pool tokens")]
    Conservation,
    #[msg("Output is below the requested minimum")]
    Slippage,
    #[msg("Quote fails the pool-favorable Gaussian invariant")]
    Invariant,
    #[msg("The market has already settled")]
    AlreadySettled,
    #[msg("The market has not reached its end slot")]
    Early,
    #[msg("Percolator has not posted an observation at or after the end slot")]
    Stale,
    #[msg("The market has not settled")]
    Unsettled,
    #[msg("Only the winning outcome can be claimed")]
    LosingSide,
}
