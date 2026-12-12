import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createAddressWithSeed, createKeyPairSignerFromBytes, fetchEncodedAccount,
  generateKeyPairSigner, lamports, writeKeyPairSigner, type Address, type Instruction, type TransactionSigner,
} from "@solana/kit";
import { getCreateAccountWithSeedInstruction, getTransferSolInstruction, SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  getCreateAssociatedTokenIdempotentInstruction, getCreateAssociatedTokenInstruction, getInitializeMint2Instruction, getMintSize,
  getMintToCheckedInstruction, TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { BOND, CLAIM, UNIT } from "./amounts";
import { prints } from "./fixture";
import { getInitializeBookInstruction } from "./generated/clearing";
import { findMarketPda, getCreateMarketInstruction } from "./generated/venue";
import { marketAccounts, readMarket, tokenAddress } from "./market";
import { clusterRpcUrl, parseSettings, type Cluster, type Settings } from "./settings";
import { connectRpc, prepare, submit, verifyCluster, type Rpc } from "./transactions";

export type Send = (payer: TransactionSigner, instructions: readonly Instruction[], description: string) => Promise<string>;
export const runDirectory = () => process.env.PRIMA_RUN_DIR ?? ".prima";
type Role = "admin" | "faucet" | "challenger" | "maker";
const confirmed = { commitment: "confirmed" } as const;

export async function loadSettings(directory = runDirectory()): Promise<Settings> {
  return parseSettings(JSON.parse(await readFile(join(directory, "market.json"), "utf8")));
}

async function getSigner(directory: string, role: Role, create: boolean) {
  const file = join(directory, `${role}.json`);
  try {
    const bytes: number[] = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) {
      throw new Error(`Invalid local ${role} keypair.`);
    }
    return createKeyPairSignerFromBytes(Uint8Array.from(bytes));
  } catch (error) {
    if (!create || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const signer = await generateKeyPairSigner(true);
    await writeKeyPairSigner(signer, file);
    return signer;
  }
}

export function loadSigner(role: Role, directory = runDirectory()) {
  return getSigner(directory, role, false);
}

async function airdrop(rpc: Rpc, owner: Address) {
  if ((await rpc.getBalance(owner, confirmed).send()).value >= 100_000_000n) return;
  const signature = await rpc.requestAirdrop(owner, lamports(2_000_000_000n), confirmed).send();
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const { value: [status] } = await rpc.getSignatureStatuses([signature]).send();
    if (status?.err) throw new Error(`Local SOL airdrop failed (${signature}).`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Local SOL airdrop did not confirm (${signature}).`);
}

async function mintInstructions(settings: Settings, faucet: TransactionSigner, owner: Address, amount: bigint) {
  const ata = await tokenAddress(settings.mint, owner);
  return [
    getCreateAssociatedTokenIdempotentInstruction({ payer: faucet, ata, owner, mint: settings.mint }),
    getMintToCheckedInstruction({ mint: settings.mint, token: ata, mintAuthority: faucet, amount, decimals: 6 }),
  ];
}

export async function claimTokens(settings: Settings, faucet: TransactionSigner, owner: Address, send?: Send) {
  const rpc = connectRpc(settings.rpcUrl, settings.cluster);
  // A rent-exempt marker and the mint happen atomically. The marker survives a process
  // restart and keeps simultaneous requests from issuing duplicate allocations.
  const seed = createHash("sha256").update(`${settings.market}:${owner}`).digest("hex").slice(0, 32);
  const marker = await createAddressWithSeed({ baseAddress: faucet.address, programAddress: SYSTEM_PROGRAM_ADDRESS, seed });
  const claimed = async () => {
    const account = await fetchEncodedAccount(rpc, marker, confirmed);
    return account.exists && account.programAddress === SYSTEM_PROGRAM_ADDRESS && account.space === 1n;
  };
  if (await claimed()) return { alreadyClaimed: true };
  const amount = await rpc.getMinimumBalanceForRentExemption(1n, confirmed).send();
  const createMarker = getCreateAccountWithSeedInstruction({
    payer: faucet, newAccount: marker, base: faucet.address, seed, amount, space: 1n, programAddress: SYSTEM_PROGRAM_ADDRESS,
  });
  const fund = getTransferSolInstruction({ source: faucet, destination: owner, amount: 50_000_000n });
  const instructions = [createMarker, fund, ...await mintInstructions(settings, faucet, owner, CLAIM)];
  try {
    const signature = send
      ? await send(faucet, instructions, `Claim 1,000 test USDC and 0.05 SOL for ${owner}`)
      : await submit(rpc, await prepare(rpc, faucet, instructions));
    return { signature, alreadyClaimed: false };
  } catch (error) {
    if (await claimed()) return { alreadyClaimed: true };
    throw error;
  }
}

export async function initializeRun(
  directory: string, url: string, makeSend: (rpc: Rpc) => Send, cluster: Cluster = "localnet", runId = 0n,
) {
  const rpcUrl = clusterRpcUrl(url, cluster);
  const rpc = connectRpc(rpcUrl, cluster);
  await verifyCluster(rpc, cluster);
  const send = makeSend(rpc);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const [admin, faucet, challenger, maker] = await Promise.all(
    (["admin", "faucet", "challenger", "maker"] as const).map((role) => getSigner(directory, role, true)),
  );
  const [market] = await findMarketPda({ admin: admin.address, runId });
  const mintSeed = cluster === "localnet" ? "dcx-demo-mint" : `dcx-mint-${runId}`;
  const mint = await createAddressWithSeed({ baseAddress: admin.address, programAddress: TOKEN_PROGRAM_ADDRESS, seed: mintSeed });
  const settings = { cluster, rpcUrl, market, mint };
  if (cluster === "devnet") {
    const funding = [[admin, 100_000_000n], [faucet, 120_000_000n], [challenger, 100_000_000n]] as const;
    const balances = await Promise.all(funding.map(async ([signer, minimum]) => ({
      owner: signer.address, minimum, balance: (await rpc.getBalance(signer.address, confirmed).send()).value,
    })));
    const unfunded = balances.filter(({ minimum, balance }) => balance < minimum);
    if (unfunded.length > 0) {
      throw new Error(`Fund these devnet operator wallets and retry: ${unfunded
        .map(({ owner, minimum }) => `${owner} (${minimum} lamports minimum)`).join(", ")}`);
    }
  }
  const accounts = await marketAccounts(settings);
  const existingBook = await fetchEncodedAccount(rpc, accounts.book, confirmed);
  if (existingBook.exists) {
    const { market: existing } = await readMarket(rpc, settings);
    if (existing.admin !== admin.address) throw new Error("The existing market has a different admin.");
  } else {
    if (cluster === "localnet") await airdrop(rpc, admin.address);
    const space = BigInt(getMintSize());
    const amount = await rpc.getMinimumBalanceForRentExemption(space, confirmed).send();
    await send(admin, [
      getCreateAccountWithSeedInstruction({
        payer: admin, newAccount: mint, base: admin.address, seed: mintSeed, amount, space, programAddress: TOKEN_PROGRAM_ADDRESS,
      }),
      getInitializeMint2Instruction({ mint, decimals: 6, mintAuthority: faucet.address }),
      getCreateMarketInstruction({
        admin, market, runId, mint, minPrice: 80n * UNIT, maxPrice: 160n * UNIT,
        initialPrice: prints[0].value, maxOpenInterest: 5n,
      }),
      getInitializeBookInstruction({ ...accounts, admin, tokenProgram: TOKEN_PROGRAM_ADDRESS }),
    ], `Create test mint ${mint} and DCX market ${market}`);
  }
  if (cluster === "localnet") {
    await airdrop(rpc, faucet.address);
    await Promise.all([airdrop(rpc, challenger.address), airdrop(rpc, maker.address)]);
  }

  const adminAta = await tokenAddress(mint, admin.address);
  if (!(await fetchEncodedAccount(rpc, adminAta, confirmed)).exists) {
    const challengerAta = await tokenAddress(mint, challenger.address);
    try {
      await send(faucet, [
        getCreateAssociatedTokenInstruction({ payer: faucet, ata: adminAta, owner: admin.address, mint }),
        getCreateAssociatedTokenIdempotentInstruction({
          payer: faucet, ata: challengerAta, owner: challenger.address, mint,
        }),
        getMintToCheckedInstruction({ mint, token: adminAta, mintAuthority: faucet, amount: BOND, decimals: 6 }),
        getMintToCheckedInstruction({ mint, token: challengerAta, mintAuthority: faucet, amount: BOND, decimals: 6 }),
      ], `Fund the bonds for ${admin.address} and ${challenger.address} with 5,000 test USDC each`);
    } catch (error) {
      // The non-idempotent creation and both mints commit together.
      if (!(await fetchEncodedAccount(rpc, adminAta, confirmed)).exists) throw error;
    }
  }
  await writeFile(join(directory, "market.json"), JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  return settings;
}
