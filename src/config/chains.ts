/**
 * NEXO PAY - Registro Extensível de Redes Blockchain
 *
 * Configuração central das redes suportadas pelo protocolo.
 * Por arquitetura, o chain ID 137 não deve ser codificado fora deste arquivo.
 */

export interface ChainConfig {
  id: number;
  name: string;
  shortName: string;
  nativeSymbol: string;
  rpcUrls: string[]; // Múltiplos RPCs para fallback
  explorerUrl: string;
  enabled: boolean;
}

export const POLYGON_CHAIN_ID = 137;

// Defaults para RPCs da Polygon (usados se VITE_POLYGON_RPC_URLS não definido)
const DEFAULT_POLYGON_RPCS = [
  'https://polygon-rpc.com',
  'https://polygon-bor-rpc.publicnode.com',
  'https://polygon.drpc.org',
];

function parseRpcUrls(): string[] {
  const envUrls = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_POLYGON_RPC_URLS) || '';
  if (envUrls.trim()) {
    return envUrls.split(',').map((u: string) => u.trim()).filter(Boolean);
  }
  // Fallback para VITE_POLYGON_RPC_URL (single) ou defaults
  const singleUrl = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_POLYGON_RPC_URL) || '';
  if (singleUrl.trim()) {
    return [singleUrl.trim()];
  }
  return DEFAULT_POLYGON_RPCS;
}

export const CHAINS: Record<number, ChainConfig> = {
  [POLYGON_CHAIN_ID]: {
    id: POLYGON_CHAIN_ID,
    name: 'Polygon PoS',
    shortName: 'Polygon',
    nativeSymbol: 'POL',
    rpcUrls: parseRpcUrls(),
    explorerUrl: 'https://polygonscan.com',
    enabled: true,
  },
};

export function getEnabledChains(): ChainConfig[] {
  return Object.values(CHAINS).filter((chain) => chain.enabled);
}

export function getChain(id: number): ChainConfig | undefined {
  return CHAINS[id];
}

/**
 * Retorna a primeira URL RPC disponível (para compatibilidade com código legado)
 * @deprecated Use getChain(id)?.rpcUrls[0] ou itere sobre rpcUrls
 */
export function getPrimaryRpcUrl(id: number): string | undefined {
  return getChain(id)?.rpcUrls[0];
}
