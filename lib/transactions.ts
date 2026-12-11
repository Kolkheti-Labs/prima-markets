import {
  appendTransactionMessageInstructions, compileTransaction, createSolanaRpc,
  createTransactionMessage, devnet, getBase64EncodedWireTransaction, getSignatureFromTransaction,
  pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction, type TransactionSigner,
} from "@solana/kit";
import { localRpcUrl } from "./settings";

const commitment = "confirmed";
// Kit uses its test-cluster brand to expose faucet RPC methods.
export function connectRpc(url: string) {
  return createSolanaRpc(devnet(localRpcUrl(url)));
}

export type Rpc = ReturnType<typeof connectRpc>;

export async function prepare(rpc: Rpc, payer: TransactionSigner, instructions: readonly Instruction[]) {
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment }).send();
  const message = pipe(
    createTransactionMessage({ version: "legacy" }),
    (tx) => setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(lifetime, tx),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
  );
  const { value: simulation } = await rpc.simulateTransaction(
    getBase64EncodedWireTransaction(compileTransaction(message)),
    { encoding: "base64", commitment, sigVerify: false },
  ).send();
  if (simulation.err) {
    const reason = simulation.logs?.find((log) => log.includes("Error Code:"));
    throw new Error(reason?.replace(/^Program log: /, "") ?? `Simulation failed (${JSON.stringify(simulation.err)})`);
  }
  return { message, lifetime, units: simulation.unitsConsumed };
}

export async function submit(rpc: Rpc, prepared: Awaited<ReturnType<typeof prepare>>) {
  const signed = await signTransactionMessageWithSigners(prepared.message);
  const signature = getSignatureFromTransaction(signed);
  try {
    await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), {
      encoding: "base64", preflightCommitment: commitment, maxRetries: 3n,
    }).send();
  } catch (error) {
    // An RPC response can be lost after submission. Report the signature for inspection.
    throw new Error(`Submission failed for ${signature}. Check its status before retrying. ${String(error)}`);
  }

  for (let attempt = 0; attempt < 45; attempt += 1) {
    const { value: [status] } = await rpc.getSignatureStatuses([signature]).send();
    if (status?.err) throw new Error(`Transaction ${signature} failed (${JSON.stringify(status.err)})`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return signature;
    if (await rpc.getBlockHeight({ commitment }).send() > prepared.lifetime.lastValidBlockHeight) break;
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
  throw new Error(`Confirmation timed out for ${signature}. Check its status before retrying.`);
}
