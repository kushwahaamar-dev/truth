import {
  ActionPostResponse,
  createPostResponse,
  ActionGetResponse,
  ActionPostRequest,
  createActionHeaders,
  ActionError,
} from "@solana/actions";
import {
  PublicKey,
  Transaction,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { BN } from "@coral-xyz/anchor";
import { BASE_URL, USDC_MINT } from "@/lib/constants";
import {
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  getAccount,
} from "@solana/spl-token";
import { fetchMarketOdds, formatOdds, formatVolume, fetchEventOutcomes } from "@/lib/polymarket-odds";
import { getMarketById } from "@/lib/polymarket";
import {
  buildBetActionHref,
  createProgram,
  deriveMarketPda,
  deriveUserBetPda,
  deriveVaultPda,
  getSolanaConnection,
  parseBetAmountToBaseUnits,
  sanitizeBlinkTitle,
  validateMarketId,
} from "@/lib/solana";

const headers = createActionHeaders();
const AMOUNT_PARAM = [
  { name: "amount", label: "Amount (USDC)", required: true, type: "number" as const },
];

export const GET = async (req: Request) => {
  try {
    const requestUrl = new URL(req.url);
    const marketId = requestUrl.searchParams.get("marketId")?.trim();

    if (!marketId) {
      const error: ActionError = { message: "Missing marketId parameter" };
      return Response.json(error, { status: 400, headers });
    }

    const [market, eventDetails, odds] = await Promise.all([
      getMarketById(marketId),
      fetchEventOutcomes(marketId),
      fetchMarketOdds(marketId),
    ]);

    const title = eventDetails?.title || market?.question || `Market: ${marketId}`;
    const image =
      eventDetails?.image ||
      market?.image ||
      "https://images.unsplash.com/photo-1611974789855-9c2a0a7236a3?w=800";

    const polymarketUrl = marketId.startsWith("demo-")
      ? null
      : `https://polymarket.com/event/${encodeURIComponent(eventDetails?.slug || marketId)}`;

    const outcomes = eventDetails?.outcomes || [];
    const hasMultipleOutcomes =
      outcomes.length > 2 || (outcomes.length > 0 && outcomes[0].name !== "Yes");

    let description = "";
    if (hasMultipleOutcomes && outcomes.length > 0) {
      const topOutcomes = outcomes.slice(0, 4);
      const oddsStr = topOutcomes.map((o) => `${o.name}: ${o.percentage}`).join(" • ");
      description = `📊 ${oddsStr}`;
      if (outcomes.length > 4) description += ` (+${outcomes.length - 4} more)`;
    } else if (odds && Number.isFinite(odds.yesPrice) && Number.isFinite(odds.noPrice)) {
      description = `📊 YES ${formatOdds(odds.yesPrice)} | NO ${formatOdds(odds.noPrice)} • 💰 Volume: ${formatVolume(odds.volume24h)}`;
    }

    if (polymarketUrl) {
      description += `\n\n🔗 View on Polymarket: ${polymarketUrl}`;
    }
    description += `\n\nPlace your bet using USDC on Solana!`;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const actions: any[] = hasMultipleOutcomes && outcomes.length > 0
      ? outcomes.slice(0, 4).map((outcome) => ({
          type: "transaction",
          label: `${outcome.name} (${outcome.percentage})`,
          href: buildBetActionHref(BASE_URL, marketId, outcome.name),
          parameters: AMOUNT_PARAM,
        }))
      : [
          {
            type: "transaction",
            label: odds && Number.isFinite(odds.yesPrice) ? `✅ YES ${formatOdds(odds.yesPrice)}` : "✅ YES",
            href: buildBetActionHref(BASE_URL, marketId, "yes"),
            parameters: AMOUNT_PARAM,
          },
          {
            type: "transaction",
            label: odds && Number.isFinite(odds.noPrice) ? `❌ NO ${formatOdds(odds.noPrice)}` : "❌ NO",
            href: buildBetActionHref(BASE_URL, marketId, "no"),
            parameters: AMOUNT_PARAM,
          },
        ];

    const payload: ActionGetResponse = {
      type: "action",
      title: sanitizeBlinkTitle(title),
      icon: image,
      description,
      label: "Bet",
      links: { actions },
    };

    return Response.json(payload, { headers });
  } catch (err) {
    console.error("GET Error:", err);
    return Response.json({ message: "Failed to fetch market data" } as ActionError, {
      status: 500,
      headers,
    });
  }
};

export const OPTIONS = async () => new Response(null, { headers });

export const POST = async (req: Request) => {
  try {
    const requestUrl = new URL(req.url);
    const rawMarketId = requestUrl.searchParams.get("marketId");
    const side = requestUrl.searchParams.get("side")?.trim();
    const amountParam = requestUrl.searchParams.get("amount");

    if (!rawMarketId || !side || !amountParam) {
      return Response.json(
        { message: "Missing required parameters: marketId, side, or amount" } as ActionError,
        { status: 400, headers }
      );
    }

    const marketId = validateMarketId(rawMarketId);
    if (!marketId) {
      return Response.json(
        { message: "Invalid marketId (must be 1-32 UTF-8 bytes)" } as ActionError,
        { status: 400, headers }
      );
    }

    const amount = parseBetAmountToBaseUnits(amountParam);
    if (amount === null) {
      return Response.json(
        { message: "Amount must be a finite number greater than 0 and within bounds" } as ActionError,
        { status: 400, headers }
      );
    }

    const body: ActionPostRequest = await req.json();

    let userPubkey: PublicKey;
    try {
      userPubkey = new PublicKey(body.account);
    } catch {
      return Response.json({ message: "Invalid account public key" } as ActionError, {
        status: 400,
        headers,
      });
    }

    const connection = getSolanaConnection();
    const program = createProgram(connection);

    const marketPda = deriveMarketPda(marketId);
    const userBetPda = deriveUserBetPda(marketPda, userPubkey);
    const vaultPda = deriveVaultPda(marketPda);

    const userTokenAccount = await getAssociatedTokenAddress(USDC_MINT, userPubkey);
    const instructions: TransactionInstruction[] = [];

    try {
      await getAccount(connection, userTokenAccount);
    } catch {
      instructions.push(
        createAssociatedTokenAccountInstruction(userPubkey, userTokenAccount, userPubkey, USDC_MINT)
      );
    }

    // The on-chain market is binary, so an outcome name cannot be mapped to a side.
    const sideLower = side.toLowerCase();
    if (sideLower !== "yes" && sideLower !== "no") {
      return Response.json(
        { message: `Unsupported side "${side}": only YES or NO bets are supported` } as ActionError,
        { status: 400, headers }
      );
    }
    const sideBoolean = sideLower === "yes";

    const placeBetIx = await program.methods
      .placeBet(new BN(amount), sideBoolean)
      .accounts({
        market: marketPda,
        userBet: userBetPda,
        vaultTokenAccount: vaultPda,
        userTokenAccount,
        user: userPubkey,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    instructions.push(placeBetIx);

    const [{ blockhash, lastValidBlockHeight }, market] = await Promise.all([
      connection.getLatestBlockhash(),
      getMarketById(marketId),
    ]);

    const transaction = new Transaction({
      feePayer: userPubkey,
      blockhash,
      lastValidBlockHeight,
    }).add(...instructions);

    const marketTitle = market?.question || marketId;

    const payload: ActionPostResponse = await createPostResponse({
      fields: {
        type: "transaction",
        transaction,
        message: `🎯 Betting ${amountParam} USDC on ${side.toUpperCase()} for "${marketTitle}"`,
      },
    });

    return Response.json(payload, { headers });
  } catch (err) {
    console.error("POST Error:", err);
    return Response.json(
      { message: err instanceof Error ? err.message : "Failed to create transaction" } as ActionError,
      { status: 500, headers }
    );
  }
};
