export interface PolyMarket {
  id: string;
  question: string;
  volume: number;
  outcomes: string[];
  endDate: string;
  image?: string;
}

// Fallback demo markets when Polymarket API is unavailable
export const MOCK_MARKETS: PolyMarket[] = [
  {
    id: "btc-100k-2025",
    question: "Will Bitcoin hit $100k by 2025?",
    volume: 15000000,
    outcomes: ["Yes", "No"],
    endDate: "2025-12-31",
    image: "https://images.unsplash.com/photo-1518546305927-5a555bb7020d?w=800",
  },
  {
    id: "eth-10k",
    question: "Will Ethereum reach $10,000?",
    volume: 8000000,
    outcomes: ["Yes", "No"],
    endDate: "2025-06-30",
    image: "https://images.unsplash.com/photo-1621761191319-c6fb2004040?w=800",
  },
  {
    id: "solana-500",
    question: "Will Solana hit $500?",
    volume: 5000000,
    outcomes: ["Yes", "No"],
    endDate: "2025-06-30",
    image: "https://images.unsplash.com/photo-1639762681485-074b7f938ba0?w=800",
  },
  {
    id: "trump-2024",
    question: "Will Trump win the 2024 presidential election?",
    volume: 50000000,
    outcomes: ["Yes", "No"],
    endDate: "2024-11-05",
  },
  {
    id: "fed-rate-cut",
    question: "Will the Fed cut rates in December 2024?",
    volume: 12000000,
    outcomes: ["Yes", "No"],
    endDate: "2024-12-31",
  },
  {
    id: "spacex-starship",
    question: "Will SpaceX Starship reach orbit by end of 2024?",
    volume: 3000000,
    outcomes: ["Yes", "No"],
    endDate: "2024-12-31",
  },
  {
    id: "ai-agi-2025",
    question: "Will AGI be achieved by 2025?",
    volume: 2000000,
    outcomes: ["Yes", "No"],
    endDate: "2025-12-31",
  },
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parsePolymarketEvent(event: Record<string, any>): PolyMarket {
  const market = Array.isArray(event.markets) ? event.markets[0] : undefined;
  let outcomes: string[] = ["Yes", "No"];
  const rawOutcomes = market?.outcomes ?? event.outcomes;
  if (typeof rawOutcomes === "string") {
    try {
      const parsed = JSON.parse(rawOutcomes);
      if (Array.isArray(parsed) && parsed.length > 0) outcomes = parsed;
    } catch {
      // keep default outcomes
    }
  } else if (Array.isArray(rawOutcomes) && rawOutcomes.length > 0) {
    outcomes = rawOutcomes;
  }

  const rawVol = Number(
    event.volume24hr ??
      event.volume24h ??
      event.volume_24h ??
      event.volume ??
      market?.volumeNum ??
      market?.volume ??
      0
  );

  return {
    id: String(event.id || market?.id || event.condition_id || ""),
    question: String(event.title || market?.question || event.question || ""),
    volume: Number.isFinite(rawVol) && rawVol >= 0 ? rawVol : 0,
    outcomes,
    endDate: String(
      event.endDate ||
        market?.endDate ||
        market?.endDateIso ||
        event.end_date ||
        event.end_date_iso ||
        ""
    ),
    image: (event.image || market?.image) as string | undefined,
  };
}

const NON_ALNUM_RE = /[^a-z0-9]/g;

export function deduplicateMarkets(markets: PolyMarket[]): PolyMarket[] {
  const seen = new Set<string>();
  const out: PolyMarket[] = [];
  for (let i = 0; i < markets.length; i++) {
    const m = markets[i];
    const key = m.question.toLowerCase().replace(NON_ALNUM_RE, "").slice(0, 40);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(m);
    }
  }
  return out;
}

export async function fetchTopMarkets(): Promise<PolyMarket[]> {
  const endpoint =
    "https://gamma-api.polymarket.com/events?limit=50&active=true&closed=false&order=volume";

  try {
    const res = await fetch(endpoint, {
      headers: { Accept: "application/json" },
      next: { revalidate: 300 },
    });

    if (!res.ok) return MOCK_MARKETS;

    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) return MOCK_MARKETS;

    return data.map(parsePolymarketEvent);
  } catch (error) {
    console.error("Polymarket Fetch Error:", error);
    return MOCK_MARKETS;
  }
}

export async function getMarketById(marketId: string): Promise<PolyMarket | null> {
  const markets = await fetchTopMarkets();
  // Demo markets are display fallbacks and must never back a real bet.
  return markets.find((m) => m.id === marketId && !MOCK_MARKETS.includes(m)) || null;
}
