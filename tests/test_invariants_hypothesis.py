"""Hypothesis property-based tests for TruthBlink core mathematical & validation invariants."""

from hypothesis import given, strategies as st

U64_MAX = (1 << 64) - 1


def claim_payout(user_win_bet: int, total_win: int, total_lose: int) -> int:
    """Exact replica of Anchor claim_winnings u128 integer payout formula."""
    total_pool = total_win + total_lose
    return (user_win_bet * total_pool) // total_win


@given(
    winners=st.lists(st.integers(min_value=1, max_value=10**12), min_size=1, max_size=25),
    losing_pool=st.integers(min_value=0, max_value=10**12),
)
def test_parimutuel_vault_solvency_and_principal_preservation(winners, losing_pool):
    total_win = sum(winners)
    total_pool = total_win + losing_pool
    assert total_pool <= U64_MAX

    payouts = [claim_payout(b, total_win, losing_pool) for b in winners]
    # Vault solvency: sum of all winner payouts never exceeds total pool
    assert sum(payouts) <= total_pool
    # Principal preservation: every winner receives at least their stake back
    for b, p in zip(winners, payouts):
        assert p >= b
        assert p <= U64_MAX


@given(
    b1=st.integers(min_value=1, max_value=10**12),
    b2=st.integers(min_value=1, max_value=10**12),
    other_win=st.integers(min_value=0, max_value=10**12),
    losing_pool=st.integers(min_value=0, max_value=10**12),
)
def test_parimutuel_payout_monotonicity(b1, b2, other_win, losing_pool):
    lo, hi = (b1, b2) if b1 <= b2 else (b2, b1)
    total_win = lo + hi + other_win
    assert claim_payout(lo, total_win, losing_pool) <= claim_payout(hi, total_win, losing_pool)
