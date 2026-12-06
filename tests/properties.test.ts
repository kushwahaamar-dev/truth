import { expect } from "chai";
import { PublicKey } from "@solana/web3.js";
import { fallbackMatch } from "../apps/web/lib/gemini";
import {
  deduplicateMarkets,
  parsePolymarketEvent,
  PolyMarket,
} from "../apps/web/lib/polymarket";
import {
  clampPrice,
  extractOutcomeName,
  formatOdds,
  formatVolume,
  getImpliedProbability,
  parseEventOutcomes,
  parseOutcomePrices,
} from "../apps/web/lib/polymarket-odds";
import {
  buildBetActionHref,
  deriveMarketPda,
  deriveUserBetPda,
  deriveVaultPda,
  MAX_BET_USDC,
  parseBetAmountToBaseUnits,
  sanitizeBlinkTitle,
  SOLANA_MAX_SEED_BYTES,
  USDC_DECIMALS,
  validateMarketId,
} from "../apps/web/lib/solana";

// Deterministic PRNG (Mulberry32) for reproducible property-based testing
function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TRIALS = 150;

describe("TruthBlink Bug-History & Domain Invariant Property Tests", () => {
  describe("Bug #1 (FIXES_APPLIED): Polymarket outcomePrices JSON string & volume parsing", () => {
    it("property: JSON-encoded outcomePrices always parse to finite [0,1] prices, never NaN%", () => {
      const rng = makeRng(101);
      for (let i = 0; i < TRIALS; i++) {
        const y = rng() * 1.4 - 0.2; // includes out-of-range [-0.2, 1.2]
        const n = rng() * 1.4 - 0.2;
        const rawJson = JSON.stringify([y.toString(), n.toString()]);
        const parsed = parseOutcomePrices(rawJson);

        expect(Number.isFinite(parsed.yesPrice)).to.equal(true);
        expect(Number.isFinite(parsed.noPrice)).to.equal(true);
        expect(parsed.yesPrice).to.be.at.least(0).and.at.most(1);
        expect(parsed.noPrice).to.be.at.least(0).and.at.most(1);

        const formatted = formatOdds(parsed.yesPrice);
        expect(formatted).to.match(/^\d+%$/);
        expect(formatted).to.not.include("NaN");
      }
    });

    it("property: missing prices[1] derives complement (1 - yesPrice), not yesPrice", () => {
      const rng = makeRng(102);
      for (let i = 0; i < TRIALS; i++) {
        const y = rng();
        const parsed = parseOutcomePrices(JSON.stringify([y.toFixed(4)]));
        expect(parsed.yesPrice + parsed.noPrice).to.be.closeTo(1, 1e-6);
      }
    });

    it("property: malformed outcomePrices strings safely fall back without throwing or NaN", () => {
      const malformed = [
        "",
        "not-json",
        "{}",
        "[]",
        '["NaN", "Infinity"]',
        null,
        undefined,
        42,
      ];
      for (const raw of malformed) {
        const { yesPrice, noPrice } = parseOutcomePrices(raw);
        expect(yesPrice).to.be.at.least(0).and.at.most(1);
        expect(noPrice).to.be.at.least(0).and.at.most(1);
        expect(formatOdds(yesPrice)).to.not.include("NaN");
      }
    });

    it("property: parsePolymarketEvent handles nested event.markets[0] and all volume fields", () => {
      const rng = makeRng(103);
      const volFields = ["volume24hr", "volume24h", "volume_24h", "volume"];
      for (let i = 0; i < TRIALS; i++) {
        const vol = Math.floor(rng() * 50_000_000);
        const field = volFields[i % volFields.length];
        const event: Record<string, unknown> = {
          id: `evt-${i}`,
          title: `Will event ${i} happen?`,
          [field]: i % 2 === 0 ? vol : String(vol),
          markets: [
            {
              outcomes: JSON.stringify(["Yes", "No"]),
              endDateIso: "2025-12-31",
            },
          ],
        };
        const parsed = parsePolymarketEvent(event);
        expect(parsed.id).to.equal(`evt-${i}`);
        expect(parsed.volume).to.equal(vol);
        expect(parsed.outcomes).to.deep.equal(["Yes", "No"]);
        expect(parsed.endDate).to.equal("2025-12-31");
      }
    });
  });

  describe("Bug #2 (FIXES_APPLIED): Blink URL encoding, title sanitization & NaN guards", () => {
    it("property: buildBetActionHref safely URI-encodes arbitrary marketId and side without param smuggling", () => {
      const hostileIds = [
        "btc-100k&side=no",
        "id?amount=999999",
        "market #1 / test",
        "team a + team b",
        "100% legit",
      ];
      const hostileSides = ["yes&amount=0", "Team A/B", ">$100,000", "≤$3,000"];

      for (const id of hostileIds) {
        for (const side of hostileSides) {
          const href = buildBetActionHref("https://example.com", id, side);
          const url = new URL(href.replace("{amount}", "10"));
          expect(url.searchParams.get("marketId")).to.equal(id);
          expect(url.searchParams.get("side")).to.equal(side);
          expect(url.searchParams.get("amount")).to.equal("10");
        }
      }
    });

    it("property: sanitizeBlinkTitle removes target emoji and trims whitespace", () => {
      const titles = [
        "🎯 Will Bitcoin hit $100k?",
        "🎯   Trimmed title  ",
        "🎯🎯 Double emoji",
        "Clean title",
      ];
      for (const t of titles) {
        const clean = sanitizeBlinkTitle(t);
        expect(clean).to.not.include("🎯");
        expect(clean).to.equal(clean.trim());
      }
    });
  });

  describe("Bug #3 (Z3 Counterexamples): Bet amount, PDA seed length & implied probability bounds", () => {
    it("property: parseBetAmountToBaseUnits rejects NaN, Infinity, <=0, and >MAX_BET_USDC", () => {
      const invalid = [
        "",
        "   ",
        "abc",
        "NaN",
        "Infinity",
        "-Infinity",
        "0",
        "-1",
        "-0.000001",
        "0.0000001", // floors to 0 base units
        String(MAX_BET_USDC + 1),
        "1e20",
      ];
      for (const raw of invalid) {
        expect(parseBetAmountToBaseUnits(raw), `expected null for "${raw}"`).to.equal(null);
      }
    });

    it("property: valid USDC amounts convert monotonically to positive safe integers", () => {
      const rng = makeRng(201);
      for (let i = 0; i < TRIALS; i++) {
        const a1 = 1e-6 + rng() * 100_000;
        const a2 = a1 + rng() * 100_000;
        const u1 = parseBetAmountToBaseUnits(a1.toFixed(6));
        const u2 = parseBetAmountToBaseUnits(a2.toFixed(6));

        expect(u1).to.be.a("number");
        expect(u2).to.be.a("number");
        expect(u1!).to.be.at.least(1);
        expect(Number.isSafeInteger(u1!)).to.equal(true);
        expect(u2!).to.be.at.least(u1!);
      }
      expect(parseBetAmountToBaseUnits(String(MAX_BET_USDC))).to.equal(
        MAX_BET_USDC * USDC_DECIMALS
      );
    });

    it("property: validateMarketId enforces Solana 32-byte UTF-8 PDA seed limit", () => {
      expect(validateMarketId("")).to.equal(null);
      expect(validateMarketId("   ")).to.equal(null);
      expect(validateMarketId("a".repeat(SOLANA_MAX_SEED_BYTES))).to.equal(
        "a".repeat(SOLANA_MAX_SEED_BYTES)
      );
      expect(validateMarketId("a".repeat(SOLANA_MAX_SEED_BYTES + 1))).to.equal(null);
      // 11 four-byte emojis = 44 UTF-8 bytes > 32, even though .length === 22
      expect(validateMarketId("🚀".repeat(11))).to.equal(null);

      // Valid market IDs derive deterministic PDAs without throwing (commit 140d8f7)
      const user = new PublicKey("11111111111111111111111111111111");
      const rng = makeRng(202);
      for (let i = 0; i < 40; i++) {
        const len = 1 + Math.floor(rng() * 32);
        const id = `m${i}_${"x".repeat(Math.max(0, len - 4))}`.slice(0, len);
        const valid = validateMarketId(id);
        expect(valid).to.equal(id);
        const marketPda1 = deriveMarketPda(valid!);
        const marketPda2 = deriveMarketPda(valid!);
        expect(marketPda1.equals(marketPda2)).to.equal(true);
        expect(deriveVaultPda(marketPda1).equals(deriveVaultPda(marketPda2))).to.equal(true);
        expect(
          deriveUserBetPda(marketPda1, user).equals(deriveUserBetPda(marketPda2, user))
        ).to.equal(true);
      }
    });

    it("property: getImpliedProbability always conserves probability (=1) and never produces NaN", () => {
      const rng = makeRng(203);
      const edgeCases: Array<[number, number]> = [
        [0, 0],
        [-1, -1],
        [NaN, NaN],
        [Infinity, -Infinity],
        [1, 1],
        [0, 1],
        [1, 0],
      ];
      for (const [y, n] of edgeCases) {
        const imp = getImpliedProbability(y, n);
        expect(Number.isFinite(imp.yes)).to.equal(true);
        expect(Number.isFinite(imp.no)).to.equal(true);
        expect(Number.isFinite(imp.spread)).to.equal(true);
        expect(imp.yes + imp.no).to.be.closeTo(1, 1e-12);
        expect(imp.spread).to.be.at.least(0).and.at.most(1);
      }

      for (let i = 0; i < TRIALS; i++) {
        const y = rng() * 2 - 0.5;
        const n = rng() * 2 - 0.5;
        const imp = getImpliedProbability(y, n);
        expect(imp.yes).to.be.at.least(0).and.at.most(1);
        expect(imp.no).to.be.at.least(0).and.at.most(1);
        expect(imp.yes + imp.no).to.be.closeTo(1, 1e-12);
        expect(imp.spread).to.be.at.least(0).and.at.most(1);
      }
    });

    it("property: clampPrice & formatVolume always produce finite, non-negative outputs", () => {
      const rng = makeRng(204);
      for (let i = 0; i < TRIALS; i++) {
        const v = (rng() - 0.2) * 10_000_000;
        expect(formatVolume(v)).to.match(/^\$\d+(\.\d+)?[KM]?$/);
        const p = clampPrice(rng() * 4 - 1.5);
        expect(p).to.be.at.least(0).and.at.most(1);
      }
      expect(formatVolume(NaN)).to.equal("$0");
      expect(formatVolume(-500)).to.equal("$0");
    });
  });

  describe("Bug #4 (Audit): Claim-to-market matching invariants & cashtag fix", () => {
    const catalog: PolyMarket[] = [
      { id: "btc-gen", question: "Will Bitcoin ETF inflows set a record?", volume: 5e6, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
      { id: "btc-price", question: "What price will Bitcoin hit in 2025?", volume: 20e6, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
      { id: "eth-price", question: "Will Ethereum hit $10,000 price?", volume: 10e6, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
      { id: "trump-gen", question: "Will Trump approval rating exceed 50%?", volume: 8e6, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
      { id: "trump-deport", question: "How many people will Trump deport in 2025?", volume: 15e6, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
      { id: "vs-1", question: "Lakers vs Celtics Game 1", volume: 2e6, outcomes: ["Yes", "No"], endDate: "2025-06-01" },
      { id: "vs-2", question: "Lakers vs Celtics Game 2", volume: 2e6, outcomes: ["Yes", "No"], endDate: "2025-06-03" },
    ];

    it("regression: cashtags ($BTC, $ETH) match with price context", () => {
      expect(fallbackMatch("$BTC going to pump to 100k!", catalog)?.id).to.equal("btc-price");
      expect(fallbackMatch("Bullish on $ETH rally this year", catalog)?.id).to.equal("eth-price");
    });

    it("property: specificity dominance — price market beats generic crypto; deportation beats generic Trump", () => {
      expect(fallbackMatch("Bitcoin bullish target 100k", catalog)?.id).to.equal("btc-price");
      expect(fallbackMatch("Trump border deportation plan", catalog)?.id).to.equal("trump-deport");
    });

    it("property: sports 'vs' requires BOTH teams and preserves first-in-catalog tie-breaking", () => {
      expect(fallbackMatch("Lakers looked great last night!", catalog)).to.equal(null);
      expect(fallbackMatch("Celtics defense is unreal!", catalog)).to.equal(null);
      expect(fallbackMatch("Lakers vs Celtics is going to be epic!", catalog)?.id).to.equal("vs-1");
    });

    it("property: determinism & conservatism on random signal-free tweets", () => {
      const words = ["coffee", "keyboard", "sunset", "garden", "pasta", "ocean", "novel", "music", "hiking", "bicycle"];
      const rng = makeRng(301);
      for (let i = 0; i < TRIALS; i++) {
        const len = 4 + Math.floor(rng() * 8);
        const tweet = Array.from({ length: len }, () => words[Math.floor(rng() * words.length)]).join(" ");
        const m1 = fallbackMatch(tweet, catalog);
        const m2 = fallbackMatch(tweet, catalog);
        expect(m1).to.equal(null);
        expect(m2).to.equal(m1);
      }
    });
  });

  describe("Outcome parsing & market deduplication invariants", () => {
    it("property: parseEventOutcomes returns multi-market outcomes sorted descending by price", () => {
      const rng = makeRng(401);
      for (let t = 0; t < 50; t++) {
        const count = 3 + Math.floor(rng() * 10);
        const markets = Array.from({ length: count }, (_, idx) => ({
          question: `Will Team${idx} win the championship?`,
          outcomePrices: JSON.stringify([rng().toFixed(4), "0.5"]),
        }));
        const details = parseEventOutcomes(`evt-${t}`, { title: "Championship", markets });
        for (let i = 1; i < details.outcomes.length; i++) {
          expect(details.outcomes[i - 1].price).to.be.at.least(details.outcomes[i].price);
          expect(details.outcomes[i].price).to.be.greaterThan(0.001);
        }
      }
      expect(extractOutcomeName("Dan Clancy out as Twitch CEO?")).to.equal("Dan Clancy (Twitch)");
      expect(extractOutcomeName("Will Bitcoin reach $120,000 by Dec 31?")).to.equal("$120,000+");
    });

    it("property: deduplicateMarkets is idempotent and preserves first occurrence", () => {
      const rng = makeRng(402);
      for (let t = 0; t < 50; t++) {
        const base: PolyMarket[] = Array.from({ length: 20 }, (_, i) => ({
          id: `id-${i}`,
          question: `Will event ${Math.floor(rng() * 8)} resolve yes?`,
          volume: i * 1000,
          outcomes: ["Yes", "No"],
          endDate: "2025-12-31",
        }));
        const once = deduplicateMarkets(base);
        const twice = deduplicateMarkets(once);
        expect(once.length).to.be.at.most(base.length);
        expect(twice).to.deep.equal(once);
      }
    });
  });
});
