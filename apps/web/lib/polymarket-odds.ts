import { getCachedMarketOdds, setCachedMarketOdds } from "./supabase";

export interface MarketOdds {
  marketId: string;
  question: string;
  yesPrice: number; // 0-1 (e.g., 0.65 = 65%)
  noPrice: number;
  volume24h: number;
  endDate: string;
  lastUpdated: Date;
}

export interface OutcomeOdds {
  name: string;
  price: number;
  percentage: string;
}

export interface EventDetails {
  id: string;
  slug: string;
  title: string;
  image?: string;
  volume24h: number;
  endDate: string;
  outcomes: OutcomeOdds[];
}

const POLYMARKET_CLOB_API = "https://clob.polymarket.com";
const POLYMARKET_GAMMA_API = "https://gamma-api.polymarket.com";

// Precompiled outcome-name extraction patterns
const RE_WILL_WIN = /Will (.+?) win/i;
const RE_LEADING_THE = /^the\s+/i;
const RE_REACH_PRICE = /reach \$?([\d,]+)/i;
const RE_DIP_PRICE = /dip to \$?([\d,]+)/i;
const RE_DEPORT = /deport ([\d,]+-[\d,]+|less than [\d,]+|[\d,]+ or more)/i;
const RE_MORE_OR_LESS = /(more|less) than ([\d,]+)/i;
const RE_CEO = /(.+?) out as (.+?) CEO/i;

export function clampPrice(price: number): number {
  if (!Number.isFinite(price)) return 0.5;
  if (price < 0) return 0;
  if (price > 1) return 1;
  return price;
}

export function parseOutcomePrices(raw: unknown): { yesPrice: number; noPrice: number } {
  let prices: unknown[] | null = null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) prices = parsed;
    } catch {
      return { yesPrice: 0.5, noPrice: 0.5 };
    }
  } else if (Array.isArray(raw)) {
    prices = raw;
  }

  if (!prices || prices.length === 0) {
    return { yesPrice: 0.5, noPrice: 0.5 };
  }

  const p0 = Number(prices[0]);
  const yesPrice = Number.isFinite(p0) ? clampPrice(p0) : 0.5;

  const p1 = prices.length > 1 ? Number(prices[1]) : NaN;
  const noPrice = Number.isFinite(p1) ? clampPrice(p1) : clampPrice(1 - yesPrice);

  return { yesPrice, noPrice };
}

function parseSafeVolume(...candidates: unknown[]): number {
  for (const val of candidates) {
    if (val === undefined || val === null || val === "") continue;
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

export async function fetchMarketOdds(marketId: string): Promise<MarketOdds | null> {
  const cached = await getCachedMarketOdds(marketId);
  if (cached) {
    return {
      marketId: cached.market_id,
      question: cached.question,
      yesPrice: clampPrice(cached.yes_price),
      noPrice: clampPrice(cached.no_price),
      volume24h: parseSafeVolume(cached.volume_24h),
      endDate: cached.end_date,
      lastUpdated: new Date(cached.updated_at),
    };
  }

  try {
    const gammaRes = await fetch(
      `${POLYMARKET_GAMMA_API}/events/${encodeURIComponent(marketId)}`,
      { next: { revalidate: 60 } }
    );

    if (gammaRes.ok) {
      const event = await gammaRes.json();
      const market = event.markets?.[0];
      if (market) {
        const { yesPrice, noPrice } = parseOutcomePrices(market.outcomePrices);
        const volume24h = parseSafeVolume(
          event.volume24hr,
          event.volume24h,
          event.volume,
          market.volumeNum,
          market.volume
        );

        const odds: MarketOdds = {
          marketId,
          question: event.title || market.question || "",
          yesPrice,
          noPrice,
          volume24h,
          endDate: event.endDate || market.endDate || market.endDateIso || "",
          lastUpdated: new Date(),
        };

        await setCachedMarketOdds(marketId, odds);
        return odds;
      }
    }

    const clobRes = await fetch(
      `${POLYMARKET_CLOB_API}/markets/${encodeURIComponent(marketId)}`,
      { next: { revalidate: 60 } }
    );

    if (clobRes.ok) {
      const data = await clobRes.json();
      const odds: MarketOdds = {
        marketId,
        question: data.question || "",
        yesPrice: clampPrice(Number(data.tokens?.[0]?.price ?? 0.5)),
        noPrice: clampPrice(Number(data.tokens?.[1]?.price ?? 0.5)),
        volume24h: parseSafeVolume(data.volume_24h),
        endDate: data.end_date_iso || "",
        lastUpdated: new Date(),
      };

      await setCachedMarketOdds(marketId, odds);
      return odds;
    }

    return null;
  } catch (error) {
    console.error("Failed to fetch market odds:", error);
    return null;
  }
}

export function formatOdds(price: number): string {
  const safe = clampPrice(price);
  return `${Math.round(safe * 100)}%`;
}

export function formatVolume(volume: number): string {
  const safe = Number.isFinite(volume) && volume > 0 ? volume : 0;
  if (safe >= 1_000_000) return `$${(safe / 1_000_000).toFixed(1)}M`;
  if (safe >= 1_000) return `$${(safe / 1_000).toFixed(1)}K`;
  return `$${safe.toFixed(0)}`;
}

export function getImpliedProbability(
  yesPrice: number,
  noPrice: number
): { yes: number; no: number; spread: number } {
  const y = clampPrice(yesPrice);
  const n = clampPrice(noPrice);
  const total = y + n;
  if (total <= 0) {
    return { yes: 0.5, no: 0.5, spread: 1 };
  }
  return {
    yes: y / total,
    no: n / total,
    spread: Math.abs(total - 1),
  };
}

export function extractOutcomeName(question: string, rawOutcomes?: unknown): string {
  const willWinMatch = RE_WILL_WIN.exec(question);
  if (willWinMatch) return willWinMatch[1].replace(RE_LEADING_THE, "").trim();

  const reachPriceMatch = RE_REACH_PRICE.exec(question);
  if (reachPriceMatch) return `$${reachPriceMatch[1]}+`;

  const dipPriceMatch = RE_DIP_PRICE.exec(question);
  if (dipPriceMatch) return `≤$${dipPriceMatch[1]}`;

  const deportMatch = RE_DEPORT.exec(question);
  if (deportMatch) {
    return deportMatch[1]
      .replace(/,000,000/g, "M")
      .replace(/,000/g, "K")
      .replace(/less than /i, "<")
      .replace(/ or more/i, "+")
      .trim();
  }

  const moreOrLessMatch = RE_MORE_OR_LESS.exec(question);
  if (moreOrLessMatch) {
    const symbol = moreOrLessMatch[1].toLowerCase() === "more" ? ">" : "<";
    return `${symbol}${moreOrLessMatch[2].replace(/,000,000/g, "M").replace(/,000/g, "K")}`;
  }

  const ceoMatch = RE_CEO.exec(question);
  if (ceoMatch) return `${ceoMatch[1]} (${ceoMatch[2]})`.trim();

  if (rawOutcomes) {
    try {
      const parsed = typeof rawOutcomes === "string" ? JSON.parse(rawOutcomes) : rawOutcomes;
      if (Array.isArray(parsed) && parsed[0] && parsed[0] !== "Yes") {
        return String(parsed[0]).trim();
      }
    } catch {
      // fall through
    }
  }

  return question.length > 30 ? `${question.substring(0, 30)}...` : question;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseEventOutcomes(eventId: string, event: Record<string, any>): EventDetails {
  const markets = Array.isArray(event.markets) ? event.markets : [];
  const outcomes: OutcomeOdds[] = [];

  if (markets.length > 2) {
    for (const market of markets) {
      const question = String(market.question || "");
      const outcomeName = extractOutcomeName(question, market.outcomes);
      let yesPrice = 0;
      try {
        const prices =
          typeof market.outcomePrices === "string"
            ? JSON.parse(market.outcomePrices)
            : market.outcomePrices;
        const parsed = Number(prices?.[0] ?? 0);
        yesPrice = Number.isFinite(parsed) ? clampPrice(parsed) : 0;
      } catch {
        yesPrice = 0;
      }

      if (yesPrice > 0.001) {
        outcomes.push({
          name: outcomeName,
          price: yesPrice,
          percentage: formatOdds(yesPrice),
        });
      }
    }
    outcomes.sort((a, b) => b.price - a.price);
  } else if (markets.length > 0) {
    const market = markets[0];
    try {
      const marketOutcomes: string[] =
        typeof market.outcomes === "string"
          ? JSON.parse(market.outcomes)
          : market.outcomes || ["Yes", "No"];
      const prices =
        typeof market.outcomePrices === "string"
          ? JSON.parse(market.outcomePrices)
          : market.outcomePrices || ["0.5", "0.5"];

      for (let i = 0; i < marketOutcomes.length; i++) {
        const rawP = Number(prices[i] ?? 0);
        const price = Number.isFinite(rawP) ? clampPrice(rawP) : 0;
        outcomes.push({
          name: marketOutcomes[i],
          price,
          percentage: formatOdds(price),
        });
      }
    } catch {
      // ignore malformed market
    }
  }

  return {
    id: eventId,
    slug: event.slug || event.ticker || eventId,
    title: event.title || event.question || "",
    image: event.image,
    volume24h: parseSafeVolume(event.volume24hr, event.volume24h, event.volume),
    endDate: event.endDate || "",
    outcomes,
  };
}

export async function fetchEventOutcomes(eventId: string): Promise<EventDetails | null> {
  try {
    const res = await fetch(
      `${POLYMARKET_GAMMA_API}/events/${encodeURIComponent(eventId)}`,
      { next: { revalidate: 60 } }
    );
    if (!res.ok) return null;
    const event = await res.json();
    return parseEventOutcomes(eventId, event);
  } catch (error) {
    console.error("Failed to fetch event outcomes:", error);
    return null;
  }
}
