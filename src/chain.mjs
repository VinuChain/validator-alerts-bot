// Read-only view of the SFC staking contract over JSON-RPC.
export const SFC_ADDRESS = '0xfc00face00000000000000000000000000000000';
/** Registry of the metadata URL each validator publishes its name in. */
export const STAKER_INFO_ADDRESS = '0xb914a0b16111bab228ae6214e6e1fd4a5eae877c';

const SELECTOR = {
  currentSealedEpoch: '0x7cacb1d6',
  lastValidatorID: '0xc7be95de',
  getValidator: '0xb5d89627',
  getEpochValidatorIDs: '0xb88a37e2',
  getEpochSnapshot: '0x39b80c00',
  getEpochOfflineTime: '0xe261641a',
  offlinePenaltyThreshold: '0x2cedb097',
  getInfo: '0x1a3cd59a',
};

const encode = (name, ...args) =>
  SELECTOR[name] + args.map((a) => BigInt(a).toString(16).padStart(64, '0')).join('');

/** Splits an eth_call result into uint256 words. A short answer is an error, never zero. */
function words(hex, min) {
  if (typeof hex !== 'string' || !/^0x([0-9a-fA-F]{64})*$/.test(hex) || (hex.length - 2) / 64 < min) {
    throw new Error(`malformed contract response: ${String(hex).slice(0, 80)}`);
  }
  return (hex.slice(2).match(/.{64}/g) ?? []).map((w) => BigInt(`0x${w}`));
}

export function createRpc(url, { timeoutMs = 20_000, batchSize = 50 } = {}) {
  async function post(body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    return res.json();
  }

  return {
    async latestBlock() {
      const reply = await post({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: ['latest', false] });
      const { number, timestamp } = reply.result ?? {};
      if (typeof number !== 'string' || typeof timestamp !== 'string') {
        throw new Error(`RPC error: ${JSON.stringify(reply.error ?? 'no latest block')}`);
      }
      return { tag: number, number: Number(number), timestamp: Number(timestamp) };
    },

    /** eth_call for every data string at one block. Any failed item fails the whole read. */
    async calls(datas, block, to = SFC_ADDRESS) {
      const out = [];
      for (let start = 0; start < datas.length; start += batchSize) {
        const chunk = datas.slice(start, start + batchSize);
        const reply = await post(
          chunk.map((data, id) => ({
            jsonrpc: '2.0',
            id,
            method: 'eth_call',
            params: [{ to, data }, block],
          })),
        );
        if (!Array.isArray(reply)) throw new Error(`RPC error: ${JSON.stringify(reply.error ?? reply)}`);
        const byId = new Map(reply.map((item) => [item.id, item]));
        chunk.forEach((_, id) => {
          const item = byId.get(id);
          if (typeof item?.result !== 'string') {
            throw new Error(`RPC eth_call failed: ${JSON.stringify(item?.error ?? 'no reply')}`);
          }
          out.push(item.result);
        });
      }
      return out;
    },
  };
}

/** False only when the registry answers that the validator never set a name record. */
export async function hasNameRecord(rpc, id) {
  const [hex] = await rpc.calls([encode('getInfo', id)], 'latest', STAKER_INFO_ADDRESS);
  return words(hex, 2)[1] !== 0n;
}

/** One consistent snapshot of the validators at the latest block. */
export async function readChain(rpc) {
  const latest = await rpc.latestBlock();
  const block = latest.tag;
  const [epochHex, lastHex, thresholdHex] = await rpc.calls(
    [encode('currentSealedEpoch'), encode('lastValidatorID'), encode('offlinePenaltyThreshold')],
    block,
  );
  const epoch = Number(words(epochHex, 1)[0]);
  const lastValidatorId = Number(words(lastHex, 1)[0]);
  const deactivateAfterSeconds = Number(words(thresholdHex, 2)[1]);
  if (!epoch || !lastValidatorId) throw new Error(`implausible chain state: epoch ${epoch}, validators ${lastValidatorId}`);

  const ids = Array.from({ length: lastValidatorId }, (_, i) => i + 1);
  const [setHex, snapshotHex, ...validatorHexes] = await rpc.calls(
    [
      encode('getEpochValidatorIDs', epoch),
      encode('getEpochSnapshot', epoch),
      ...ids.map((id) => encode('getValidator', id)),
    ],
    block,
  );

  const set = words(setHex, 2);
  const inSet = set.slice(2, 2 + Number(set[1])).map(Number);
  if (inSet.length === 0) throw new Error(`no validators in sealed epoch ${epoch}`);
  const epochEndTime = Number(words(snapshotHex, 1)[0]);

  const offlineHexes = await rpc.calls(
    inSet.map((id) => encode('getEpochOfflineTime', epoch, id)),
    block,
  );
  const offline = new Map(inSet.map((id, i) => [id, Number(words(offlineHexes[i], 1)[0])]));

  const validators = ids.map((id, i) => {
    const [status, , deactivatedEpoch, stake, createdEpoch, , auth] = words(validatorHexes[i], 7);
    return {
      id,
      status: Number(status),
      stake,
      deactivatedEpoch: Number(deactivatedEpoch),
      createdEpoch: Number(createdEpoch),
      address: `0x${auth.toString(16).padStart(40, '0')}`,
      inSet: offline.has(id),
      offlineSeconds: offline.get(id) ?? 0,
    };
  });

  return {
    block: latest.number,
    blockTime: latest.timestamp,
    now: Math.floor(Date.now() / 1000),
    epoch,
    epochEndTime,
    lastValidatorId,
    deactivateAfterSeconds,
    validators,
  };
}
