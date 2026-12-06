import { NextResponse } from "next/server";
import { findMatchingMarket } from "@/lib/gemini";
import {
  fetchMarketOdds,
  formatOdds,
  formatVolume,
  fetchEventOutcomes,
} from "@/lib/polymarket-odds";
import {
  deduplicateMarkets,
  MOCK_MARKETS,
  parsePolymarketEvent,
  PolyMarket,
} from "@/lib/polymarket";

const POLYMARKET_GAMMA_API = "https://gamma-api.polymarket.com";

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

export async function POST(req: Request) {
  try {
    const { tweetText } = await req.json();

    if (!tweetText || typeof tweetText !== "string") {
      return NextResponse.json(
        { error: "Missing or invalid tweetText" },
        { status: 400 }
      );
    }

    let markets: PolyMarket[] = [];

    try {
      const endpoints = [
        `${POLYMARKET_GAMMA_API}/events?limit=500&active=true&closed=false`,
        `${POLYMARKET_GAMMA_API}/events?limit=200&active=true&closed=false&order=volume&ascending=false`,
        `${POLYMARKET_GAMMA_API}/markets?limit=50&active=true&closed=false`,
      ];

      const responses = await Promise.allSettled(
        endpoints.map((endpoint) =>
          fetch(endpoint, {
            headers: { Accept: "application/json" },
            next: { revalidate: 300 },
          }).then((res) => (res.ok ? res.json() : []))
        )
      );

      for (const result of responses) {
        if (result.status === "fulfilled" && Array.isArray(result.value)) {
          for (const raw of result.value) {
            const parsed = parsePolymarketEvent(raw);
            if (parsed.question.length > 10) markets.push(parsed);
          }
        }
      }
    } catch (error) {
      console.error("[search-market] Error fetching markets:", error);
    }

    markets = deduplicateMarkets(
      markets.length < 20 ? [...markets, ...MOCK_MARKETS] : markets
    );

    const matchedMarket = await findMatchingMarket(tweetText, markets);
    if (!matchedMarket) {
      return NextResponse.json({
        found: false,
        message: "No matching market found for this tweet",
      });
    }

    const [eventDetails, odds] = await Promise.all([
      fetchEventOutcomes(matchedMarket.id),
      fetchMarketOdds(matchedMarket.id),
    ]);

    const polymarketUrl = matchedMarket.id.startsWith("demo-")
      ? null
      : `https://polymarket.com/event/${encodeURIComponent(eventDetails?.slug || matchedMarket.id)}`;

    const title = eventDetails?.title || matchedMarket.question;
    const yesPrice = odds?.yesPrice ?? 0.5;
    const noPrice = odds?.noPrice ?? 0.5;

    return NextResponse.json({
      found: true,
      marketId: matchedMarket.id,
      question: title,
      polymarketUrl,
      outcomes: eventDetails?.outcomes || [
        { name: "Yes", price: yesPrice, percentage: formatOdds(yesPrice) },
        { name: "No", price: noPrice, percentage: formatOdds(noPrice) },
      ],
      odds: odds
        ? {
            yes: formatOdds(odds.yesPrice),
            no: formatOdds(odds.noPrice),
            yesPrice: odds.yesPrice,
            noPrice: odds.noPrice,
            volume24h: odds.volume24h,
            volume: formatVolume(odds.volume24h),
          }
        : null,
      market: {
        id: matchedMarket.id,
        question: title,
        volume: eventDetails?.volume24h || matchedMarket.volume,
        endDate: eventDetails?.endDate || matchedMarket.endDate,
        image: eventDetails?.image || matchedMarket.image,
      },
    });
  } catch (error) {
    console.error("[search-market] Error:", error);
    return NextResponse.json(
      {
        error: "Internal server error",
        message: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}
