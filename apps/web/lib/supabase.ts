import { createClient, SupabaseClient } from "@supabase/supabase-js";

// Initialize Supabase client (optional - for caching)
let supabase: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient | null {
  if (supabase) return supabase;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;

  if (!url || !key) {
    console.warn("Supabase not configured - caching disabled");
    return null;
  }

  supabase = createClient(url, key);
  return supabase;
}

// Types for cached data
export interface CachedMarketMapping {
  id: string;
  tweet_id: string;
  tweet_text: string;
  market_id: string;
  market_question: string;
  confidence: number;
  created_at: string;
  expires_at: string;
}

export interface CachedMarketData {
  id: string;
  market_id: string;
  question: string;
  yes_price: number;
  no_price: number;
  volume_24h: number;
  end_date: string;
  updated_at: string;
}

// Cache tweet -> market mappings
export async function getCachedMapping(
  tweetId: string
): Promise<CachedMarketMapping | null> {
  const client = getSupabase();
  if (!client) return null;

  try {
    const { data, error } = await client
      .from("market_mappings")
      .select("*")
      .eq("tweet_id", tweetId)
      .gt("expires_at", new Date().toISOString())
      .single();

    if (error || !data) return null;
    return data as CachedMarketMapping;
  } catch {
    return null;
  }
}

export async function setCachedMapping(
  tweetId: string,
  tweetText: string,
  marketId: string,
  marketQuestion: string,
  confidence: number = 0.8
): Promise<void> {
  const client = getSupabase();
  if (!client) return;

  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + 24); // 24hr cache

  try {
    await client.from("market_mappings").upsert({
      tweet_id: tweetId,
      tweet_text: tweetText.substring(0, 500), // Limit text length
      market_id: marketId,
      market_question: marketQuestion,
      confidence,
      expires_at: expiresAt.toISOString(),
    });
  } catch (error) {
    console.error("Failed to cache mapping:", error);
  }
}

// Cache market odds data
export async function getCachedMarketOdds(
  marketId: string
): Promise<CachedMarketData | null> {
  const client = getSupabase();
  if (!client) return null;

  try {
    const fiveMinutesAgo = new Date();
    fiveMinutesAgo.setMinutes(fiveMinutesAgo.getMinutes() - 5);

    const { data, error } = await client
      .from("market_odds")
      .select("*")
      .eq("market_id", marketId)
      .gt("updated_at", fiveMinutesAgo.toISOString())
      .single();

    if (error || !data) return null;
    return data as CachedMarketData;
  } catch {
    return null;
  }
}

export async function setCachedMarketOdds(
  marketId: string,
  data: {
    question: string;
    yesPrice: number;
    noPrice: number;
    volume24h: number;
    endDate: string;
  }
): Promise<void> {
  const client = getSupabase();
  if (!client) return;

  try {
    await client.from("market_odds").upsert({
      market_id: marketId,
      question: data.question,
      yes_price: data.yesPrice,
      no_price: data.noPrice,
      volume_24h: data.volume24h,
      end_date: data.endDate,
      updated_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Failed to cache odds:", error);
  }
}

