use anchor_lang::prelude::*;

use crate::error::ErrorCode;

#[account]
pub struct Market {
    pub authority: Pubkey,      // 32
    pub external_id: String,    // 4 + len
    pub total_yes: u64,         // 8
    pub total_no: u64,          // 8
    pub resolved: bool,         // 1
    pub outcome: Option<bool>,  // 2 (1 + 1)
    pub bump: u8,               // 1
}

impl Market {
    // Calculate space needed: 8 (discriminator) + 32 + (4 + 32) + 8 + 8 + 1 + 2 + 1 = ~100 bytes roughly
    // Using a generous buffer for external_id string length
    pub const MAX_SIZE: usize = 8 + 32 + (4 + 50) + 8 + 8 + 1 + 2 + 1; 

    /// What `bet` can claim: its share of the winning side, applied to the whole pool.
    pub fn payout_for(&self, bet: &UserBet) -> Result<u64> {
        require!(self.resolved, ErrorCode::MarketNotResolved);
        require!(!bet.claimed, ErrorCode::AlreadyClaimed);

        let outcome_yes = self.outcome.ok_or(ErrorCode::MarketNotResolved)?;
        let total_pool = self.total_yes.checked_add(self.total_no).ok_or(ErrorCode::MathOverflow)?;

        let (stake, winning_total) = if outcome_yes {
            (bet.amount_yes, self.total_yes)
        } else {
            (bet.amount_no, self.total_no)
        };
        if winning_total == 0 {
            // Nobody backed the winning side, so refund stakes instead of locking the vault.
            let refund = bet.amount_yes.checked_add(bet.amount_no).ok_or(ErrorCode::MathOverflow)?;
            require!(refund > 0, ErrorCode::YouLost);
            return Ok(refund);
        }
        require!(stake > 0, ErrorCode::YouLost);

        let payout = (stake as u128)
            .checked_mul(total_pool as u128).ok_or(ErrorCode::MathOverflow)?
            .checked_div(winning_total as u128).ok_or(ErrorCode::MathOverflow)?;
        Ok(payout as u64)
    }
}

#[account]
pub struct UserBet {
    pub owner: Pubkey,          // 32
    pub amount_yes: u64,        // 8
    pub amount_no: u64,         // 8
    pub claimed: bool,          // 1
    pub bump: u8,               // 1
}

impl UserBet {
    pub const SIZE: usize = 8 + 32 + 8 + 8 + 1 + 1;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn market(total_yes: u64, total_no: u64, outcome: Option<bool>) -> Market {
        Market {
            authority: Pubkey::default(),
            external_id: "btc-100k".to_string(),
            total_yes,
            total_no,
            resolved: outcome.is_some(),
            outcome,
            bump: 0,
        }
    }

    fn bet(amount_yes: u64, amount_no: u64) -> UserBet {
        UserBet { owner: Pubkey::default(), amount_yes, amount_no, claimed: false, bump: 0 }
    }

    // Small xorshift so the random cases are the same on every run.
    fn next(seed: &mut u64) -> u64 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        *seed
    }

    #[test]
    fn splits_the_pool_by_share_of_the_winning_side() {
        let yes = market(300, 100, Some(true));
        assert_eq!(yes.payout_for(&bet(150, 0)).unwrap(), 200);
        let no = market(300, 100, Some(false));
        assert_eq!(no.payout_for(&bet(0, 25)).unwrap(), 100);
        // A bet on both sides is paid only for the side that won.
        assert_eq!(yes.payout_for(&bet(75, 100)).unwrap(), 100);
        assert_eq!(no.payout_for(&bet(75, 100)).unwrap(), 400);
    }

    #[test]
    fn rounds_down() {
        let m = market(3, 7, Some(true));
        assert_eq!(m.payout_for(&bet(1, 0)).unwrap(), 3);
        assert_eq!(m.payout_for(&bet(2, 0)).unwrap(), 6);
    }

    #[test]
    fn refunds_stakes_when_nobody_backed_the_winner() {
        let m = market(0, 100, Some(true));
        assert_eq!(m.payout_for(&bet(0, 40)).unwrap(), 40);
        assert_eq!(m.payout_for(&bet(0, 60)).unwrap(), 60);
        assert_eq!(m.payout_for(&bet(0, 0)), Err(ErrorCode::YouLost.into()));
        assert_eq!(market(100, 0, Some(false)).payout_for(&bet(100, 0)).unwrap(), 100);
    }

    #[test]
    fn refuses_losers_early_claims_and_second_claims() {
        assert_eq!(market(300, 100, Some(true)).payout_for(&bet(0, 100)), Err(ErrorCode::YouLost.into()));
        assert_eq!(market(300, 100, Some(false)).payout_for(&bet(300, 0)), Err(ErrorCode::YouLost.into()));
        assert_eq!(market(300, 100, None).payout_for(&bet(300, 0)), Err(ErrorCode::MarketNotResolved.into()));
        let claimed = UserBet { claimed: true, ..bet(300, 0) };
        assert_eq!(market(300, 100, Some(true)).payout_for(&claimed), Err(ErrorCode::AlreadyClaimed.into()));
    }

    #[test]
    fn handles_the_largest_pool_and_rejects_one_past_it() {
        let m = market(u64::MAX - 5, 5, Some(true));
        assert_eq!(m.payout_for(&bet(u64::MAX - 5, 0)).unwrap(), u64::MAX);
        let too_big = market(u64::MAX, 1, Some(true));
        assert_eq!(too_big.payout_for(&bet(1, 0)), Err(ErrorCode::MathOverflow.into()));
    }

    #[test]
    fn never_pays_out_more_than_the_pool_or_less_than_a_winning_stake() {
        let mut seed = 0x5eed;
        for _ in 0..2_000 {
            let outcome_yes = next(&mut seed) % 2 == 0;
            let losing = next(&mut seed) % 1_000_000_000_000;
            let mut stakes: Vec<u64> = (0..1 + next(&mut seed) % 25)
                .map(|_| 1 + next(&mut seed) % 1_000_000_000_000)
                .collect();
            stakes.sort_unstable();
            let winning: u64 = stakes.iter().sum();
            let m = if outcome_yes {
                market(winning, losing, Some(true))
            } else {
                market(losing, winning, Some(false))
            };

            let mut paid = 0;
            let mut previous = 0;
            for &stake in &stakes {
                let b = if outcome_yes { bet(stake, 0) } else { bet(0, stake) };
                let payout = m.payout_for(&b).unwrap();
                assert!(payout >= stake, "a winner lost part of their stake");
                assert!(payout >= previous, "a larger stake was paid less");
                previous = payout;
                paid += payout;
            }
            assert!(paid <= winning + losing, "paid {paid} from a pool of {}", winning + losing);
        }
    }
}
