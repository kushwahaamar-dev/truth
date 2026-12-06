import { GoogleGenerativeAI } from "@google/generative-ai";
import type { PolyMarket } from "./polymarket";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

const MODEL_NAMES = [
  "gemini-2.0-flash-exp",
  "gemini-1.5-flash-latest",
  "gemini-1.5-flash-001",
  "gemini-pro",
];

// Hoisted static keyword tables (zero per-call allocation)
const CRYPTO_ENTRIES: ReadonlyArray<[string, readonly string[]]> = [
  ["bitcoin", ["bitcoin", "btc", "$btc"]],
  ["ethereum", ["ethereum", "eth", "$eth", "ether"]],
  ["solana", ["solana", "sol", "$sol"]],
  ["xrp", ["xrp", "$xrp", "ripple"]],
  ["dogecoin", ["doge", "dogecoin", "$doge"]],
];

const PRICE_KEYWORDS = [
  "pump", "dump", "moon", "crash", "bullish", "bearish",
  "surge", "plunge", "rally", "ath", "all time high",
  "price", "hit", "100k", "150k", "200k", "$", "target",
  "2025", "prediction", "year", "end of", "eoy",
];

const TRUMP_KEYWORDS = ["trump", "donald", "maga", "47", "potus"];
const POLITICAL_KEYWORDS = [
  "election", "president", "vote", "democrat", "republican",
  "nominee", "candidate", "2028", "2024", "congress", "senate",
];
const FED_KEYWORDS = [
  "fed", "federal reserve", "interest rate", "rate cut",
  "rate hike", "fomc", "powell", "recession", "inflation",
];
const AI_KEYWORDS = [
  "ai", "artificial intelligence", "openai", "chatgpt",
  "gpt", "claude", "gemini", "llm",
];
const CEO_KEYWORDS = ["ceo", "fired", "resign", "step down", "leadership"];

const CONFERENCE_ENTRIES: ReadonlyArray<[string, readonly string[]]> = [
  ["big 12", ["big 12", "big12", "byu", "tcu", "texas tech", "ttu", "oklahoma state", "kansas state", "iowa state", "cincinnati", "ucf", "houston"]],
  ["sec", ["sec", "alabama", "georgia", "lsu", "tennessee", "texas", "oklahoma", "florida", "auburn", "ole miss"]],
  ["big 10", ["big 10", "big10", "ohio state", "michigan", "penn state", "wisconsin", "iowa", "oregon", "usc"]],
  ["acc", ["acc", "clemson", "florida state", "miami", "nc state", "duke", "louisville", "virginia tech"]],
];

const CFB_KEYWORDS = [
  "championship", "title", "title game", "playoff", "cfp",
  "ranked", "top 10", "top 12", "make the playoff",
];
const NFC_TEAMS = [
  "eagles", "cowboys", "commanders", "49ers", "seahawks", "rams", "cardinals",
  "packers", "bears", "lions", "vikings", "saints", "falcons", "panthers", "buccaneers",
];
const AFC_TEAMS = [
  "chiefs", "bills", "dolphins", "jets", "patriots", "ravens", "bengals", "steelers",
  "browns", "texans", "colts", "jaguars", "titans", "broncos", "raiders", "chargers",
];
const PL_TEAMS = [
  "arsenal", "manchester city", "man city", "liverpool", "chelsea",
  "tottenham", "spurs", "manchester united", "man united",
];

const RE_VS_SPLIT = /\s+vs\.?\s+/;
const RE_TOKEN = /\$?[a-z0-9]+/g;
const RE_BIG12 = /big12/g;
const RE_BIG10 = /big10/g;
const RE_SEC = /sec\b/g;
const RE_ACC = /acc\b/g;

interface SportsVsEntry {
  order: number;
  market: PolyMarket;
  team2Words: string[];
}

interface MarketIndex {
  cryptoPrice: Map<string, PolyMarket>;
  cryptoAny: Map<string, PolyMarket>;
  trumpDeport?: PolyMarket;
  trumpCabinet?: PolyMarket;
  trumpAny?: PolyMarket;
  political?: PolyMarket;
  fedRate?: PolyMarket;
  fedAny?: PolyMarket;
  ai?: PolyMarket;
  ceo?: PolyMarket;
  superBowl?: PolyMarket;
  confChamp: Map<string, PolyMarket>;
  cfpChamp?: PolyMarket;
  nfcChamp?: PolyMarket;
  afcChamp?: PolyMarket;
  pl?: PolyMarket;
  // Inverted index from team1 word (>4 chars) -> list of vs markets in catalog order
  sportsByTeam1: Map<string, SportsVsEntry[]>;
}

const marketIndexCache = new WeakMap<PolyMarket[], MarketIndex>();

function buildMarketIndex(markets: PolyMarket[]): MarketIndex {
  const idx: MarketIndex = {
    cryptoPrice: new Map(),
    cryptoAny: new Map(),
    confChamp: new Map(),
    sportsByTeam1: new Map(),
  };

  for (let i = 0; i < markets.length; i++) {
    const m = markets[i];
    const q = m.question.toLowerCase();

    for (let c = 0; c < CRYPTO_ENTRIES.length; c++) {
      const name = CRYPTO_ENTRIES[c][0];
      if (q.includes(name)) {
        if (!idx.cryptoAny.has(name)) idx.cryptoAny.set(name, m);
        if (!idx.cryptoPrice.has(name) && (q.includes("price") || q.includes("hit"))) {
          idx.cryptoPrice.set(name, m);
        }
      }
    }

    if (q.includes("trump")) {
      if (!idx.trumpAny) idx.trumpAny = m;
      if (!idx.trumpDeport && q.includes("deport")) idx.trumpDeport = m;
      if (!idx.trumpCabinet && (q.includes("cabinet") || q.includes("secretary"))) {
        idx.trumpCabinet = m;
      }
    }

    if (
      !idx.political &&
      (q.includes("election") ||
        q.includes("president") ||
        q.includes("nominee") ||
        q.includes("congress") ||
        q.includes("senate"))
    ) {
      idx.political = m;
    }

    const hasFed = q.includes("fed");
    if (
      !idx.fedRate &&
      ((hasFed && q.includes("rate")) || q.includes("rate cut") || q.includes("rate hike"))
    ) {
      idx.fedRate = m;
    }
    if (!idx.fedAny && (hasFed || q.includes("recession") || q.includes("inflation"))) {
      idx.fedAny = m;
    }

    if (
      !idx.ai &&
      (q.includes("ai") || q.includes("artificial intelligence") || q.includes("openai"))
    ) {
      idx.ai = m;
    }

    if (!idx.ceo && q.includes("ceo")) idx.ceo = m;
    if (!idx.superBowl && q.includes("super bowl")) idx.superBowl = m;

    if (q.includes("championship") || q.includes("winner")) {
      for (let c = 0; c < CONFERENCE_ENTRIES.length; c++) {
        const conf = CONFERENCE_ENTRIES[c][0];
        if (!idx.confChamp.has(conf) && q.includes(conf)) {
          idx.confChamp.set(conf, m);
        }
      }
    }

    if (!idx.cfpChamp && q.includes("college football champion")) idx.cfpChamp = m;
    if (!idx.nfcChamp && q.includes("nfc champion")) idx.nfcChamp = m;
    if (!idx.afcChamp && q.includes("afc champion")) idx.afcChamp = m;
    if (!idx.pl && q.includes("premier league")) idx.pl = m;

    if (q.includes(" vs ") || q.includes(" vs. ")) {
      const parts = q.split(RE_VS_SPLIT);
      if (parts.length === 2) {
        const t1 = extractLongWords(parts[0]);
        const t2 = extractLongWords(parts[1]);
        if (t1.length > 0 && t2.length > 0) {
          const entry: SportsVsEntry = { order: i, market: m, team2Words: t2 };
          for (let w = 0; w < t1.length; w++) {
            const word = t1[w];
            let list = idx.sportsByTeam1.get(word);
            if (!list) {
              list = [];
              idx.sportsByTeam1.set(word, list);
            }
            list.push(entry);
          }
        }
      }
    }
  }

  return idx;
}

function extractLongWords(segment: string): string[] {
  const words: string[] = [];
  const matches = segment.match(RE_TOKEN);
  if (!matches) return words;
  for (let i = 0; i < matches.length; i++) {
    const w = matches[i];
    if (w.length > 4) words.push(w);
  }
  return words;
}

function getMarketIndex(markets: PolyMarket[]): MarketIndex {
  let idx = marketIndexCache.get(markets);
  if (!idx) {
    idx = buildMarketIndex(markets);
    marketIndexCache.set(markets, idx);
  }
  return idx;
}

function tokenizeLower(lowerText: string): Set<string> {
  const tokens = new Set<string>();
  const matches = lowerText.match(RE_TOKEN);
  if (matches) {
    for (let i = 0; i < matches.length; i++) {
      const tok = matches[i];
      tokens.add(tok);
      // Also store bare form without leading '$' so '$btc' matches both '$btc' and 'btc'
      if (tok.charCodeAt(0) === 36 && tok.length > 1) {
        tokens.add(tok.slice(1));
      }
    }
  }
  return tokens;
}

function includesAny(text: string, keywords: readonly string[]): boolean {
  for (let i = 0; i < keywords.length; i++) {
    if (text.includes(keywords[i])) return true;
  }
  return false;
}

export async function findMatchingMarket(
  tweetText: string,
  markets: PolyMarket[]
): Promise<PolyMarket | null> {
  if (!markets.length) return null;

  if (!process.env.GEMINI_API_KEY) {
    return fallbackMatch(tweetText, markets);
  }

  const marketsList = markets
    .map((m) => `- ID: ${m.id} | Question: ${m.question}`)
    .join("\n");

  const prompt = `You are a prediction market matchmaker for a decentralized betting platform.

I will give you a Tweet text and a list of active prediction markets.
Your goal is to identify if the Tweet is discussing the SPECIFIC event in one of the markets.

Rules:
1. Return ONLY the ID of the matching market (nothing else).
2. If no market matches with high confidence, return exactly "null".
3. Be strict. Vague or tangential matches should be rejected.
4. The tweet must be making a claim or discussing the specific event/outcome.

Tweet: "${tweetText}"

Active Markets:
${marketsList}

Your response (just the market ID or "null"):`;

  try {
    let result;
    let lastError;

    for (const modelName of MODEL_NAMES) {
      try {
        const model = genAI.getGenerativeModel({ model: modelName });
        result = await model.generateContent(prompt);
        break;
      } catch (e: unknown) {
        lastError = e;
      }
    }

    if (!result) {
      throw lastError || new Error("All Gemini models failed");
    }

    const text = result.response.text().trim();
    if (!text || text.toLowerCase() === "null") return null;

    const matchedId = text.replace(/['"]/g, "").trim();
    return markets.find((m) => m.id === matchedId) || null;
  } catch (error) {
    console.error("Gemini API Error:", error);
    return fallbackMatch(tweetText, markets);
  }
}

// Strict keyword-based fallback - only match when highly confident
export function fallbackMatch(
  tweetText: string,
  markets: PolyMarket[]
): PolyMarket | null {
  if (!markets.length || !tweetText) return null;

  const lowerText = tweetText.toLowerCase();
  const tokens = tokenizeLower(lowerText);
  const idx = getMarketIndex(markets);

  // 1. Crypto matching (requires both crypto token AND price/prediction context)
  if (includesAny(lowerText, PRICE_KEYWORDS)) {
    for (let i = 0; i < CRYPTO_ENTRIES.length; i++) {
      const [cryptoName, aliases] = CRYPTO_ENTRIES[i];
      let hasCrypto = false;
      for (let a = 0; a < aliases.length; a++) {
        if (tokens.has(aliases[a])) {
          hasCrypto = true;
          break;
        }
      }
      if (hasCrypto) {
        const match = idx.cryptoPrice.get(cryptoName) || idx.cryptoAny.get(cryptoName);
        if (match) return match;
      }
    }
  }

  // 2. Trump matching
  if (includesAny(lowerText, TRUMP_KEYWORDS)) {
    if (
      (lowerText.includes("deport") ||
        lowerText.includes("immigration") ||
        lowerText.includes("border")) &&
      idx.trumpDeport
    ) {
      return idx.trumpDeport;
    }
    if (
      (lowerText.includes("cabinet") ||
        lowerText.includes("secretary") ||
        lowerText.includes("appointment")) &&
      idx.trumpCabinet
    ) {
      return idx.trumpCabinet;
    }
    if (idx.trumpAny) return idx.trumpAny;
  }

  // 3. Political matching
  if (idx.political && includesAny(lowerText, POLITICAL_KEYWORDS)) {
    return idx.political;
  }

  // 4. Fed / Economy matching
  if (includesAny(lowerText, FED_KEYWORDS)) {
    if ((lowerText.includes("cut") || lowerText.includes("hike")) && idx.fedRate) {
      return idx.fedRate;
    }
    if (idx.fedAny) return idx.fedAny;
  }

  // 5. AI / Tech matching
  if (idx.ai && includesAny(lowerText, AI_KEYWORDS)) {
    return idx.ai;
  }

  // 6. CEO / Company matching
  if (idx.ceo && includesAny(lowerText, CEO_KEYWORDS)) {
    return idx.ceo;
  }

  // 7. Sports "vs" matching (strict: BOTH teams must be mentioned; preserve first-in-catalog order)
  if (idx.sportsByTeam1.size > 0) {
    let bestOrder = Infinity;
    let bestMarket: PolyMarket | null = null;
    tokens.forEach((tok) => {
      if (tok.length <= 4) return;
      const candidates = idx.sportsByTeam1.get(tok);
      if (!candidates) return;
      for (let i = 0; i < candidates.length; i++) {
        const entry = candidates[i];
        if (entry.order >= bestOrder) break; // candidates are in ascending catalog order
        for (let w = 0; w < entry.team2Words.length; w++) {
          if (tokens.has(entry.team2Words[w])) {
            bestOrder = entry.order;
            bestMarket = entry.market;
            break;
          }
        }
      }
    });
    if (bestMarket) return bestMarket;
  }

  // 8. Super Bowl
  if (idx.superBowl && (lowerText.includes("super bowl") || lowerText.includes("superbowl"))) {
    return idx.superBowl;
  }

  // 9. College Football Conferences
  const normalizedText = lowerText
    .replace(RE_BIG12, "big 12")
    .replace(RE_BIG10, "big 10")
    .replace(RE_SEC, "sec ")
    .replace(RE_ACC, "acc ");

  if (includesAny(normalizedText, CFB_KEYWORDS)) {
    const hasPlayoff = normalizedText.includes("playoff") || normalizedText.includes("cfp");
    for (let i = 0; i < CONFERENCE_ENTRIES.length; i++) {
      const [conf, teams] = CONFERENCE_ENTRIES[i];
      if (includesAny(normalizedText, teams)) {
        const confMarket = idx.confChamp.get(conf);
        if (confMarket) return confMarket;
        if (hasPlayoff && idx.cfpChamp) return idx.cfpChamp;
      }
    }
  }

  // 10. NFL Conferences
  const hasNflContext =
    lowerText.includes("champion") ||
    lowerText.includes("super bowl") ||
    lowerText.includes("playoff");

  if (hasNflContext) {
    if (idx.nfcChamp && (lowerText.includes("nfc") || includesAny(lowerText, NFC_TEAMS))) {
      return idx.nfcChamp;
    }
    if (idx.afcChamp && (lowerText.includes("afc") || includesAny(lowerText, AFC_TEAMS))) {
      return idx.afcChamp;
    }
  }

  // 11. Premier League
  if (
    idx.pl &&
    (lowerText.includes("title") || lowerText.includes("champion") || lowerText.includes("league")) &&
    includesAny(lowerText, PL_TEAMS)
  ) {
    return idx.pl;
  }

  return null;
}
