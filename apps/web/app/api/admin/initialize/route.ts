import { NextResponse } from "next/server";
import { SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { USDC_MINT } from "@/lib/constants";
import {
  createProgram,
  deriveMarketPda,
  deriveVaultPda,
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

    const { marketId: rawMarketId } = await req.json();
    const marketId = validateMarketId(rawMarketId);

    if (!marketId) {
      return NextResponse.json(
        { error: "Missing or invalid marketId (must be 1-32 UTF-8 bytes)" },
        { status: 400 }
      );
    }

    const adminKeypair = loadAdminKeypair();
    if (!adminKeypair) {
      return NextResponse.json({ error: "Admin wallet not configured" }, { status: 500 });
    }

    const program = createProgram(getSolanaConnection(), adminKeypair);
    const marketPda = deriveMarketPda(marketId);
    const vaultPda = deriveVaultPda(marketPda);

    try {
      await program.account.market.fetch(marketPda);
      return NextResponse.json(
        { error: "Market already exists", marketPda: marketPda.toBase58() },
        { status: 400 }
      );
    } catch {
      // Market doesn't exist yet
    }

    const tx = await program.methods
      .initializeMarket(marketId)
      .accounts({
        market: marketPda,
        vaultTokenAccount: vaultPda,
        mint: USDC_MINT,
        authority: adminKeypair.publicKey,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    return NextResponse.json({
      success: true,
      signature: tx,
      marketId,
      marketPda: marketPda.toBase58(),
      vaultPda: vaultPda.toBase58(),
    });
  } catch (error) {
    console.error("Initialize Market Error:", error);
    return NextResponse.json(
      {
        error: "Failed to initialize market",
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}
