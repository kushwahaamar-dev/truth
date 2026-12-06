import { NextResponse } from "next/server";
import {
  createProgram,
  deriveMarketPda,
  getSolanaConnection,
  loadAdminKeypair,
  validateMarketId,
  verifyAdminAuth,
} from "@/lib/solana";

export async function POST(req: Request) {
  try {
    if (!verifyAdminAuth(req)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { marketId: rawMarketId, outcomeYes } = await req.json();
    const marketId = validateMarketId(rawMarketId);

    if (!marketId || typeof outcomeYes !== "boolean") {
      return NextResponse.json(
        { error: "Invalid marketId (1-32 UTF-8 bytes) or outcomeYes" },
        { status: 400 }
      );
    }

    const adminKeypair = loadAdminKeypair();
    if (!adminKeypair) {
      return NextResponse.json({ error: "Admin wallet not configured" }, { status: 500 });
    }

    const program = createProgram(getSolanaConnection(), adminKeypair);
    const marketPda = deriveMarketPda(marketId);

    const tx = await program.methods
      .resolveMarket(outcomeYes)
      .accounts({ market: marketPda, authority: adminKeypair.publicKey })
      .rpc();

    return NextResponse.json({
      success: true,
      signature: tx,
      marketId,
      outcome: outcomeYes ? "YES" : "NO",
    });
  } catch (error) {
    console.error("Resolve API Error:", error);
    return NextResponse.json(
      {
        error: "Failed to resolve market",
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}
