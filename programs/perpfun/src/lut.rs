//! Gaussian loss g(z) = phi(z) - z Phi(-z) for z >= 0.
//!
//! The invariant is score = min(x,y) - L*g(|x-y|/L) >= 0. We sample g using
//! both the CDF and PDF and interpolate rounded-up Q32 nodes. Interpolation
//! uses the exact integer remainder, so there is no intermediate rounding.
use anchor_lang::prelude::*;

use crate::{gaussian_table::GAUSSIAN_LOSS_Q32, MarketError};

pub const Q32: u64 = 1 << 32;
pub const STEPS_PER_UNIT: u64 = 256;
pub const LAST_NODE: usize = GAUSSIAN_LOSS_Q32.len() - 1;

// For h=1/256, the secant error is at most h²*max(g'')/8, with g''=phi<0.4.
// In Q32 that is <3277; two more units cover upward node quantization and
// numerical generation. At z>=8, 0<g(z)<=g(8)<1/Q32.
pub const INTERPOLATION_MARGIN: u64 = 3279;

pub fn seed_amount(l: u64) -> Result<u64> {
    let n = wide_mul(l, GAUSSIAN_LOSS_Q32[0])?;
    let q = u128::from(Q32);
    let rounded = n
        .checked_add(q - 1)
        .ok_or(MarketError::Arithmetic)?
        .checked_div(q)
        .ok_or(MarketError::Arithmetic)?;
    u64::try_from(rounded).map_err(|_| error!(MarketError::Arithmetic))
}

/// Returns a lower bound on the Gaussian score and its maximum shortfall in Q32.
pub fn score(x: u64, y: u64, l: u64) -> Result<(i128, i128)> {
    require!(l > 0, MarketError::ZeroAmount);
    let scaled = wide_mul(x.abs_diff(y), STEPS_PER_UNIT)?;
    let l128 = u128::from(l);
    let node = scaled.checked_div(l128).ok_or(MarketError::Arithmetic)?;
    let (penalty, margin) =
        if node >= u128::try_from(LAST_NODE).map_err(|_| MarketError::Arithmetic)? {
            (wide_mul(l, GAUSSIAN_LOSS_Q32[LAST_NODE])?, l128)
        } else {
            let index = usize::try_from(node).map_err(|_| MarketError::Arithmetic)?;
            let a = GAUSSIAN_LOSS_Q32[index];
            let b = GAUSSIAN_LOSS_Q32[index + 1];
            let slope = a.checked_sub(b).ok_or(MarketError::Arithmetic)?;
            let rem = scaled.checked_rem(l128).ok_or(MarketError::Arithmetic)?;
            let reduction = u128::from(slope)
                .checked_mul(rem)
                .ok_or(MarketError::Arithmetic)?;
            let penalty = wide_mul(l, a)?
                .checked_sub(reduction)
                .ok_or(MarketError::Arithmetic)?;
            (penalty, wide_mul(l, INTERPOLATION_MARGIN)?)
        };
    let reserve = signed(wide_mul(x.min(y), Q32)?)?;
    let lower = reserve
        .checked_sub(signed(penalty)?)
        .ok_or(MarketError::Arithmetic)?;
    Ok((lower, signed(margin)?))
}

pub fn verify_swap(old_x: u64, old_y: u64, x: u64, y: u64, l: u64) -> Result<()> {
    let (old_lower, old_margin) = score(old_x, old_y, l)?;
    let (new_lower, _) = score(x, y, l)?;
    let old_upper = old_lower
        .checked_add(old_margin)
        .ok_or(MarketError::Arithmetic)?;
    require!(
        new_lower >= 0 && new_lower >= old_upper,
        MarketError::Invariant
    );
    Ok(())
}

fn wide_mul(a: u64, b: u64) -> Result<u128> {
    u128::from(a)
        .checked_mul(u128::from(b))
        .ok_or_else(|| error!(MarketError::Arithmetic))
}

fn signed(value: u128) -> Result<i128> {
    i128::try_from(value).map_err(|_| error!(MarketError::Arithmetic))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_and_swap_bounds_cover_u64() {
        for l in [1, 1_000_000, u64::MAX] {
            let r = seed_amount(l).expect("seed");
            assert!(score(r, r, l).expect("balanced").0 >= 0);
            assert!(score(r - 1, r - 1, l).expect("underfunded").0 < 0);
            assert_eq!(score(u64::MAX, 1, l), score(1, u64::MAX, l));
            assert!(verify_swap(r, r, r, r, l).is_err());
        }
        assert!(score(1, 1, 0).is_err());
    }
}
