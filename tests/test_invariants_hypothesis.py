"""Hypothesis property-based tests for TruthBlink core mathematical & validation invariants."""

import math
from urllib.parse import parse_qs, quote, urlparse
from hypothesis import given, strategies as st

U64_MAX = (1 << 64) - 1
JS_MAX_SAFE_INT = (1 << 53) - 1
USDC_DECIMALS = 1_000_000
MAX_BET_USDC = 1_000_000_000
SOLANA_MAX_SEED_BYTES = 32


def claim_payout(user_win_bet: int, total_win: int, total_lose: int) -> int:
    """Exact replica of Anchor claim_winnings u128 integer payout formula."""
    total_pool = total_win + total_lose
    return (user_win_bet * total_pool) // total_win


def implied_probability(yes_price: float, no_price: float) -> tuple[float, float, float]:
    y = 0.5 if not math.isfinite(yes_price) else min(1.0, max(0.0, yes_price))
    n = 0.5 if not math.isfinite(no_price) else min(1.0, max(0.0, no_price))
    total = y + n
    if total <= 0.0:
        return 0.5, 0.5, 1.0
    return y / total, n / total, abs(total - 1.0)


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


@given(
    yes_price=st.floats(allow_nan=True, allow_infinity=True),
    no_price=st.floats(allow_nan=True, allow_infinity=True),
)
def test_implied_probability_conservation(yes_price, no_price):
    iy, ino, spread = implied_probability(yes_price, no_price)
    assert math.isfinite(iy) and math.isfinite(ino) and math.isfinite(spread)
    assert 0.0 <= iy <= 1.0
    assert 0.0 <= ino <= 1.0
    assert abs((iy + ino) - 1.0) < 1e-12
    assert 0.0 <= spread <= 1.0


@given(
    amount=st.floats(min_value=1e-6, max_value=MAX_BET_USDC, allow_nan=False, allow_infinity=False)
)
def test_usdc_base_unit_bounds(amount):
    units = math.floor(amount * USDC_DECIMALS)
    assert 1 <= units <= JS_MAX_SAFE_INT <= U64_MAX


@given(
    market_id=st.text(min_size=1, max_size=32),
    side=st.text(min_size=1, max_size=32),
)
def test_blink_url_encoding_prevents_param_smuggling(market_id, side):
    href = (
        f"https://example.com/api/actions/bet"
        f"?marketId={quote(market_id, safe='')}&side={quote(side, safe='')}&amount=10"
    )
    qs = parse_qs(urlparse(href).query, keep_blank_values=True)
    assert qs["marketId"] == [market_id]
    assert qs["side"] == [side]
    assert qs["amount"] == ["10"]
