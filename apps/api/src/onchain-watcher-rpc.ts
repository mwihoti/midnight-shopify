/**
 * Default `OnchainWatcherRpcSource` (`@veilcommerce/payments`'s `onchain-watcher` adapter):
 * raw JSON-RPC `eth_getLogs` over the ERC-20 `Transfer` event, matching the EXACT salted amount an
 * invoice was created with (plan section 6; ADR-0007 decision 2).
 *
 * OWNER-BLOCKED / NEVER EXERCISED LIVE (docs/M3_REPORT.md): there is no reachable Base Sepolia RPC
 * endpoint in this environment. The block-range lookback below is a pragmatic simplification for a
 * short-lived invoice window, not a general-purpose indexer - a production deployment would want a
 * proper indexer rather than scanning raw logs on every poll.
 */
import type { OnchainTransferObservation, OnchainWatcherRpcSource } from '@veilcommerce/payments';

/** `keccak256("Transfer(address,address,uint256)")` - the standard ERC-20 Transfer event topic. */
const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

function addressTopic(address: string): string {
  const hex = address.toLowerCase().replace(/^0x/, '');
  return `0x${hex.padStart(64, '0')}`;
}

export interface JsonRpcTransferSourceOptions {
  label: string;
  rpcUrl: string;
  usdcContractAddress: string;
  /** How many blocks back from the chain tip to search; defaults to 5000. */
  lookbackBlocks?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}

interface JsonRpcLog {
  transactionHash: string;
  data: string;
  blockNumber: string;
}

async function rpcCall<T>(
  rpcUrl: string,
  fetchImpl: typeof fetch,
  method: string,
  params: unknown[],
): Promise<T> {
  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) {
    throw new Error(`onchain-watcher JSON-RPC ${method} failed (${response.status})`);
  }
  const body = (await response.json()) as { result?: T; error?: { message: string } };
  if (body.error)
    throw new Error(`onchain-watcher JSON-RPC ${method} error: ${body.error.message}`);
  if (body.result === undefined)
    throw new Error(`onchain-watcher JSON-RPC ${method} returned no result`);
  return body.result;
}

export function createJsonRpcTransferSource(
  options: JsonRpcTransferSourceOptions,
): OnchainWatcherRpcSource {
  const fetchImpl = options.fetchImpl ?? fetch;
  const lookback = options.lookbackBlocks ?? 5000;
  return {
    label: options.label,
    async findExactTransfer(payeeAddress, _token, amountBaseUnits) {
      const latestHex = await rpcCall<string>(options.rpcUrl, fetchImpl, 'eth_blockNumber', []);
      const latest = Number.parseInt(latestHex, 16);
      const fromBlock = Math.max(0, latest - lookback);
      const logs = await rpcCall<JsonRpcLog[]>(options.rpcUrl, fetchImpl, 'eth_getLogs', [
        {
          address: options.usdcContractAddress,
          topics: [ERC20_TRANSFER_TOPIC, null, addressTopic(payeeAddress)],
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: 'latest',
        },
      ]);
      const match = logs.find((log) => BigInt(log.data) === amountBaseUnits);
      if (!match) return null;
      const blockNumber = Number.parseInt(match.blockNumber, 16);
      const block = await rpcCall<{ timestamp: string } | null>(
        options.rpcUrl,
        fetchImpl,
        'eth_getBlockByNumber',
        [match.blockNumber, false],
      );
      const observation: OnchainTransferObservation = {
        txHash: match.transactionHash,
        confirmations: Math.max(0, latest - blockNumber),
        occurredAt: block ? new Date(Number.parseInt(block.timestamp, 16) * 1000) : new Date(),
      };
      return observation;
    },
  };
}
