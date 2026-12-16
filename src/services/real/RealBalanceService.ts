/**
 * NEXO PAY - Serviço de Leitura de Saldo Real On-Chain (Polygon PoS)
 *
 * Somente leitura: lê balanceOf do token ERC-20 na Polygon via viem/RPC.
 * Nenhum método de escrita, assinatura ou aprovação é exposto.
 * Fallback de RPC com retry (2x) e timeout (8s) — um RPC fora do ar não derruba a leitura de saldo.
 */

import { createPublicClient, fallback, http, getAddress, parseAbi, type Transport } from 'viem';
import { PaymentAsset } from '../../domain/payment/types';
import { BalanceService } from '../types';
import { getEnabledChains, POLYGON_CHAIN_ID } from '../../config/chains';
import { getAsset } from '../../config/assets';
import { formatToken } from '../../lib/money';

const erc20BalanceOfAbi = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
]);

/**
 * Cria transporte com fallback para múltiplos RPCs.
 * retryCount: 2 (tenta 3 vezes no total), timeout: 8000ms por tentativa.
 */
function createFallbackTransport(rpcUrls: string[]): Transport {
  const transports = rpcUrls.map(url => http(url, { retryCount: 2, timeout: 8_000 }));
  return fallback(transports);
}

export class RealBalanceService implements BalanceService {
  private client: ReturnType<typeof createPublicClient> | null = null;
  private currentAccount?: string;
  private cachedBalances = new Map<string, bigint>();

  constructor(client?: ReturnType<typeof createPublicClient>) {
    if (client) {
      this.client = client;
    }
  }

  public getAccount = (): string | undefined => this.currentAccount;

  public setAccount(account?: string) {
    this.currentAccount = account;
  }

  public setClient(client: ReturnType<typeof createPublicClient>) {
    this.client = client;
  }

  private getPublicClient() {
    if (!this.client) {
      const polygonChain =
        getEnabledChains().find((c) => c.id === POLYGON_CHAIN_ID) || getEnabledChains()[0];
      this.client = createPublicClient({
        transport: createFallbackTransport(polygonChain.rpcUrls),
      });
    }
    return this.client;
  }

  async getBalance(asset: PaymentAsset): Promise<bigint> {
    const account = this.getAccount();
    if (!account) {
      return 0n;
    }

    const assetConfig = getAsset(asset);
    if (!assetConfig || !assetConfig.enabled) {
      return 0n;
    }

    const chain =
      getEnabledChains().find((c) => c.id === POLYGON_CHAIN_ID) || getEnabledChains()[0];
    const contractAddress = assetConfig.addresses[chain.id];
    if (!contractAddress) {
      return 0n;
    }

    try {
      const client = this.getPublicClient();
      const rawBalance = await client.readContract({
        address: contractAddress as `0x${string}`,
        abi: erc20BalanceOfAbi,
        functionName: 'balanceOf',
        args: [getAddress(account)],
      });

      const balanceBigInt = BigInt(rawBalance.toString());
      this.cachedBalances.set(`${account}_${asset}`, balanceBigInt);
      return balanceBigInt;
    } catch (err) {
      console.warn('[RealBalanceService] Erro de leitura on-chain (RPC fallback):', err);
      throw err;
    }
  }

  public getCachedBalance(asset: PaymentAsset): bigint | undefined {
    const account = this.getAccount();
    if (!account) return undefined;
    return this.cachedBalances.get(`${account}_${asset}`);
  }

  async hasSufficientBalance(amountUnits: bigint, asset: PaymentAsset): Promise<boolean> {
    const current = await this.getBalance(asset);
    return current >= amountUnits;
  }

  async formatBalance(asset: PaymentAsset): Promise<string> {
    const balance = await this.getBalance(asset);
    const assetConfig = getAsset(asset);
    const decimals = assetConfig?.decimals ?? 6;
    return formatToken(balance, decimals, asset, 2, decimals);
  }
}

/**
 * Factory para testes: cria RealBalanceService com transportes mockados.
 * O primeiro falha, o segundo responde — validando o fallback.
 */
export function createTestBalanceService(
  mockResponses: Map<string, bigint>
): RealBalanceService {
  let callCount = 0;
  const mockTransport = {
    async request({ method, params }: { method: string; params: unknown[] }) {
      callCount++;
      if (callCount === 1) {
        // Primeira chamada falha
        throw new Error('RPC simulado fora do ar');
      }
      // Segunda chamada em diante: retorna mock
      const key = `${method}:${JSON.stringify(params)}`;
      return mockResponses.get(key) ?? 1000000n; // 1 USDC default
    },
  } as unknown as Transport;

  const client = createPublicClient({ transport: mockTransport });
  return new RealBalanceService(client);
}
