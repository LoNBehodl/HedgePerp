//! Round 4 deployment (program commit 9431d6216fa59b9db422c14d8bc6898253835937).
//! Layout and deployment manifest in percolator-cli 290f0e0538a5c50809d02ab199bc7f38a1d5f2b8.
use anchor_lang::prelude::*;

use crate::MarketError;

pub const PERCOLATOR_PROGRAM_ID: Pubkey = pubkey!("EUj4Jj8SY3MpkboazJWLeUMmZjCAwwaUhkAGXZQNfLnB");
pub const BTC_USD: Pubkey = pubkey!("4EWHoCLweWAbb1DZ2sUfLRLnL9xvNJEwhnekaV7qthAp");
pub const ETH_USD: Pubkey = pubkey!("74R9JRiAPgt1J7Aq9UVS2uhzY8hNds6J5tEjGwqAbB16");
pub const MARKET_SIZE: usize = 416;
pub const MAGIC_MARKET: u32 = 0x5054_4b4d;
pub const K_ZERO: u64 = 1 << 62;
pub const PREM_ZERO: u64 = 1 << 62;
pub const SLOTS_PER_8H: u64 = 72_000;

pub mod offset {
    pub const MAGIC: usize = 0;
    pub const STATUS: usize = 4;
    pub const MARKET_ID: usize = 8;
    pub const MARK_PRICE: usize = 112;
    pub const LAST_ORACLE_SLOT: usize = 120;
    pub const K_LONG: usize = 304;
    pub const K_SHORT: usize = 312;
    pub const FUNDING_CFG: usize = 400;
    pub const PREMIUM_EWMA: usize = 408;
}

#[cfg(feature = "devnet")]
pub const SOURCE_OWNER: Pubkey = pubkey!("4xw3wdbqbTXWKdxYkSYgfsk3GX2YTbKsiefKwFr9Q6TM");
#[cfg(not(feature = "devnet"))]
pub const SOURCE_OWNER: Pubkey = PERCOLATOR_PROGRAM_ID;

#[derive(Debug, PartialEq, Eq)]
pub struct SourceMarket {
    pub id: u64,
    pub status: u16,
    pub mark_price: u64,
    pub last_oracle_slot: u64,
    pub k_long: u64,
    pub k_short: u64,
    pub funding_cfg: u64,
    pub premium_ewma: u64,
}

impl SourceMarket {
    pub fn from_account(account: &AccountInfo<'_>) -> Result<Self> {
        require_keys_eq!(*account.owner, SOURCE_OWNER, MarketError::SourceOwner);
        let source = Self::decode(&account.try_borrow_data()?)?;
        #[cfg(not(feature = "devnet"))]
        require!(
            (*account.key == BTC_USD && source.id == 1)
                || (*account.key == ETH_USD && source.id == 6),
            MarketError::SourceMarket
        );
        Ok(source)
    }

    pub fn decode(data: &[u8]) -> Result<Self> {
        use offset::*;
        require_eq!(data.len(), MARKET_SIZE, MarketError::SourceSize);
        require_eq!(
            u32::from_le_bytes(read(data, MAGIC)?),
            MAGIC_MARKET,
            MarketError::SourceMagic
        );
        Ok(Self {
            id: u64::from_le_bytes(read(data, MARKET_ID)?),
            status: u16::from_le_bytes(read(data, STATUS)?),
            mark_price: u64::from_le_bytes(read(data, MARK_PRICE)?),
            last_oracle_slot: u64::from_le_bytes(read(data, LAST_ORACLE_SLOT)?),
            k_long: u64::from_le_bytes(read(data, K_LONG)?),
            k_short: u64::from_le_bytes(read(data, K_SHORT)?),
            funding_cfg: u64::from_le_bytes(read(data, FUNDING_CFG)?),
            premium_ewma: u64::from_le_bytes(read(data, PREMIUM_EWMA)?),
        })
    }
}

fn read<const N: usize>(data: &[u8], offset: usize) -> Result<[u8; N]> {
    data.get(offset..)
        .and_then(|bytes| bytes.first_chunk::<N>())
        .copied()
        .ok_or_else(|| error!(MarketError::SourceSize))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_round_four_offsets_and_unsigned_bias() {
        let mut bytes = [0; 416];
        bytes[..4].copy_from_slice(b"MKTP");
        bytes[4..6].copy_from_slice(&2_u16.to_le_bytes());
        for (start, value) in [
            (8, 6),
            (112, 1_850_000_000),
            (120, 71_999),
            (304, K_ZERO - 90),
            (312, K_ZERO + 90),
            (400, 405_324_395_992_842_340),
            (408, PREM_ZERO - 543),
        ] {
            bytes[start..start + 8].copy_from_slice(&value.to_le_bytes());
        }
        assert_eq!(
            SourceMarket::decode(&bytes).expect("market"),
            SourceMarket {
                id: 6,
                status: 2,
                mark_price: 1_850_000_000,
                last_oracle_slot: 71_999,
                k_long: K_ZERO - 90,
                k_short: K_ZERO + 90,
                funding_cfg: 405_324_395_992_842_340,
                premium_ewma: PREM_ZERO - 543,
            }
        );
        assert!(SourceMarket::decode(&bytes[..415]).is_err());
        bytes[0] = 0;
        assert!(SourceMarket::decode(&bytes).is_err());
    }
}
