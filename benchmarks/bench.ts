import { performance } from "node:perf_hooks";
import { findMatchingMarket } from "../apps/web/lib/gemini.ts";
import type { PolyMarket } from "../apps/web/lib/polymarket.ts";

// Silence noisy console logs during benchmark timing
const origLog = console.log;
const origWarn = console.warn;

function generateMarkets(count: number): PolyMarket[] {
  const markets: PolyMarket[] = [
    { id: "m-btc", question: "What price will Bitcoin hit by end of 2025?", volume: 50_000_000, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
    { id: "m-eth", question: "Will Ethereum reach $10,000 in 2025?", volume: 25_000_000, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
    { id: "m-sol", question: "Will Solana hit $500 price target?", volume: 15_000_000, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
    { id: "m-trump-deport", question: "How many people will Trump deport in 2025?", volume: 30_000_000, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
    { id: "m-trump-cab", question: "Who will Trump pick for cabinet secretary?", volume: 12_000_000, outcomes: ["Yes", "No"], endDate: "2025-06-30" },
    { id: "m-election", question: "Who will win the 2028 presidential election?", volume: 40_000_000, outcomes: ["Yes", "No"], endDate: "2028-11-05" },
    { id: "m-fed-rate", question: "Will the Fed cut interest rates in Q1 2025?", volume: 20_000_000, outcomes: ["Yes", "No"], endDate: "2025-03-31" },
    { id: "m-ai", question: "Will OpenAI release GPT-5 AI model in 2025?", volume: 18_000_000, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
    { id: "m-ceo", question: "Dan Clancy out as Twitch CEO in 2025?", volume: 5_000_000, outcomes: ["Yes", "No"], endDate: "2025-12-31" },
    { id: "m-sb", question: "Who will win the Super Bowl LIX?", volume: 60_000_000, outcomes: ["Yes", "No"], endDate: "2025-02-10" },
    { id: "m-big12", question: "Big 12 Championship winner 2025?", volume: 8_000_000, outcomes: ["Yes", "No"], endDate: "2025-12-06" },
    { id: "m-nfc", question: "NFC Champion 2025?", volume: 14_000_000, outcomes: ["Yes", "No"], endDate: "2025-01-26" },
    { id: "m-afc", question: "AFC Champion 2025?", volume: 16_000_000, outcomes: ["Yes", "No"], endDate: "2025-01-26" },
    { id: "m-pl", question: "Premier League winner 2025-26?", volume: 22_000_000, outcomes: ["Yes", "No"], endDate: "2026-05-25" },
  ];

  const teamsA = [
    "Lakers", "Celtics", "Warriors", "Nuggets", "Bucks", "Heat", "Knicks", "Suns",
    "Mavericks", "Thunder", "Clippers", "Rockets", "Spurs", "Grizzlies", "Pelicans",
    "Hawks", "Bulls", "Cavaliers", "Pistons", "Pacers", "Magic", "Raptors", "Wizards",
  ];
  const teamsB = [
    "Yankees", "Dodgers", "Astros", "Braves", "Phillies", "Padres", "Mets", "Cubs",
    "Orioles", "Rangers", "Mariners", "Twins", "Tigers", "Royals", "RedSox", "Giants",
    "Cardinals", "Brewers", "Diamondbacks", "Guardians", "BlueJays", "Rays", "Marlins",
  ];

  // Fill with realistic sports "vs" markets and general markets up to `count`
  let idx = 0;
  while (markets.length < count) {
    if (idx % 2 === 0) {
      const a = teamsA[idx % teamsA.length];
      const b = teamsB[Math.floor(idx / 2) % teamsB.length];
      markets.push({
        id: `m-vs-${idx}`,
        question: `NBA/MLB Interleague: ${a} City vs ${b} United Game ${idx}`,
        volume: 100_000 + idx * 1000,
        outcomes: ["Yes", "No"],
        endDate: "2025-12-31",
      });
    } else {
      markets.push({
        id: `m-gen-${idx}`,
        question: `Will global event scenario #${idx} happen before Q4 2025?`,
        volume: 50_000 + idx * 500,
        outcomes: ["Yes", "No"],
        endDate: "2025-12-31",
      });
    }
    idx++;
  }
  return markets;
}

const SAMPLE_TWEETS = [
  "Bitcoin is going to pump to 100k before end of 2025, ultra bullish!",
  "Just bought more $ETH expecting a massive rally this year",
  "Trump announces new border deportation plan starting Monday",
  "Will the Fed cut interest rates at the next FOMC meeting?",
  "OpenAI GPT-5 is going to change everything in artificial intelligence",
  "Rumors that the CEO might resign after this quarter",
  "Lakers vs Yankees would be a wild matchup tonight",
  "Super Bowl LIX is going to be insane this year",
  "Kansas State has a real shot at the Big 12 championship game",
  "Eagles looking unstoppable for the NFC champion title",
  "Chiefs vs Bills for AFC playoff dominance",
  "Arsenal can finally win the Premier League title this season",
  "Just had a great iced coffee on a sunny Tuesday morning!",
  "Does anyone have recommendations for a good mechanical keyboard?",
  "Watching the sunset over the Pacific ocean right now, peaceful vibes",
  "Working on my TypeScript compiler optimization tonight",
  "Unrelated tweet about gardening tomatoes and basil in summer",
  "Another random tweet with zero prediction market signals whatsoever",
  "Cooking pasta carbonara from scratch, no cream allowed!",
  "Reading a great sci-fi novel about orbital habitats and starships",
];

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  delete process.env.GEMINI_API_KEY;
  const markets = generateMarkets(500);
  const WARMUP = 15;
  const RUNS = 100;

  console.log = () => {};
  console.warn = () => {};

  // Warmup
  for (let i = 0; i < WARMUP; i++) {
    for (const tweet of SAMPLE_TWEETS) {
      await findMatchingMarket(tweet, markets);
    }
  }

  // Timed runs (Warm catalog: WeakMap index reused across tweets)
  const warmTimesMs: number[] = [];
  let matchedCount = 0;
  for (let r = 0; r < RUNS; r++) {
    const t0 = performance.now();
    for (const tweet of SAMPLE_TWEETS) {
      const m = await findMatchingMarket(tweet, markets);
      if (r === 0 && m) matchedCount++;
    }
    warmTimesMs.push(performance.now() - t0);
  }

  // Timed runs (Cold catalog: fresh markets array per batch, forcing index rebuild)
  const coldTimesMs: number[] = [];
  for (let r = 0; r < RUNS; r++) {
    const freshMarkets = markets.slice();
    const t0 = performance.now();
    for (const tweet of SAMPLE_TWEETS) {
      await findMatchingMarket(tweet, freshMarkets);
    }
    coldTimesMs.push(performance.now() - t0);
  }

  console.log = origLog;
  console.warn = origWarn;

  const report = (label: string, times: number[]) => {
    times.sort((a, b) => a - b);
    const median = percentile(times, 50);
    const p25 = percentile(times, 25);
    const p75 = percentile(times, 75);
    const p95 = percentile(times, 95);
    console.log(`\n--- ${label} ---`);
    console.log(`Runs:       ${RUNS} (after ${WARMUP} warmup runs)`);
    console.log(`Matched:    ${matchedCount}/${SAMPLE_TWEETS.length} tweets`);
    console.log(`Median:     ${median.toFixed(3)} ms / batch (${(median / SAMPLE_TWEETS.length).toFixed(4)} ms / tweet)`);
    console.log(`IQR:        ${p25.toFixed(3)} - ${p75.toFixed(3)} ms (spread ${(p75 - p25).toFixed(3)} ms)`);
    console.log(`p95:        ${p95.toFixed(3)} ms`);
    console.log(`Min / Max:  ${times[0].toFixed(3)} / ${times[times.length - 1].toFixed(3)} ms`);
  };

  console.log("=== TruthBlink Market Matching Benchmark (20 tweets x 500 markets) ===");
  report("Warm Catalog (cached MarketIndex)", warmTimesMs);
  report("Cold Catalog (fresh 500-market array per batch)", coldTimesMs);
}

main();
