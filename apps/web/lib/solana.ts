import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import { AnchorProvider, Idl, Program } from "@coral-xyz/anchor";
import bs58 from "bs58";
import IDL from "./idl/truthblink.json";
import {
  BET_SEED,
  MARKET_SEED,
  PROGRAM_ID,
  SOLANA_RPC_URL,
  VAULT_SEED,
} from "./constants";

export const SOLANA_MAX_SEED_BYTES = 32;
export const USDC_DECIMALS = 1_000_000;
export const MAX_BET_USDC = 1_000_000_000;

export function validateMarketId(marketId: unknown): string | null {
  if (typeof marketId !== "string") return null;
  const trimmed = marketId.trim();
  if (!trimmed) return null;
  if (Buffer.byteLength(trimmed, "utf8") > SOLANA_MAX_SEED_BYTES) return null;
  return trimmed;
}

export function parseBetAmountToBaseUnits(amountParam: string): number | null {
  if (typeof amountParam !== "string" || !amountParam.trim()) return null;
  const parsed = Number(amountParam);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_BET_USDC) {
    return null;
  }
  const baseUnits = Math.floor(parsed * USDC_DECIMALS);
  if (baseUnits < 1 || !Number.isSafeInteger(baseUnits)) return null;
  return baseUnits;
}

export function buildBetActionHref(
  baseUrl: string,
  marketId: string,
  side: string
): string {
  return `${baseUrl}/api/actions/bet?marketId=${encodeURIComponent(marketId)}&side=${encodeURIComponent(side)}&amount={amount}`;
}

export function sanitizeBlinkTitle(title: string): string {
  return title.replace(/🎯\s*/g, "").trim();
}

export function getSolanaConnection(): Connection {
  return new Connection(SOLANA_RPC_URL, "confirmed");
}

export function verifyAdminAuth(req: Request): boolean {
  const adminKey = process.env.ADMIN_API_KEY;
  return Boolean(adminKey && req.headers.get("authorization") === `Bearer ${adminKey}`);
}

export function loadAdminKeypair(): Keypair | null {
  const secret = process.env.ADMIN_PRIVATE_KEY;
  if (!secret) return null;
  return Keypair.fromSecretKey(bs58.decode(secret));
}

export function createProgram(connection: Connection, signer?: Keypair): Program {
  const kp = signer || Keypair.generate();
  const wallet = {
    publicKey: kp.publicKey,
    signTransaction: async <T extends Transaction | VersionedTransaction>(tx: T): Promise<T> => {
      if (signer && tx instanceof Transaction) tx.sign(signer);
      return tx;
    },
    signAllTransactions: async <T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> => {
      if (signer) txs.forEach((tx) => { if (tx instanceof Transaction) tx.sign(signer); });
      return txs;
    },
  };
  const provider = new AnchorProvider(connection, wallet as AnchorProvider["wallet"], {
    commitment: "confirmed",
  });
  return new Program(IDL as Idl, PROGRAM_ID, provider);
}

export function deriveMarketPda(marketId: string): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from(MARKET_SEED), Buffer.from(marketId)],
    PROGRAM_ID
  )[0];
}

export function deriveVaultPda(marketPda: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from(VAULT_SEED), marketPda.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function deriveUserBetPda(marketPda: PublicKey, userPubkey: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from(BET_SEED), marketPda.toBuffer(), userPubkey.toBuffer()],
    PROGRAM_ID
  )[0];
}
