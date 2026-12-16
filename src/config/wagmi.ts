/**
 * NEXO PAY - Configuração do Reown AppKit com WagmiAdapter
 *
 * Provê conexão moderna com mais de 350 carteiras Web3 (MetaMask, Rainbow, Trust Wallet, etc.)
 * Fallback de RPC com retry (2x) e timeout (8s) — um RPC fora do ar não derruba a leitura de saldo.
 * Login social desabilitado no MVP (ENABLE_SOCIAL_LOGIN = false).
 */

import { createAppKit } from '@reown/appkit/react';
import { WagmiAdapter } from '@reown/appkit-adapter-wagmi';
import { polygon } from '@reown/appkit/networks';
import { http, fallback, type Transport } from 'viem';
import { CHAINS, POLYGON_CHAIN_ID } from './chains';
import { ENABLE_SOCIAL_LOGIN, VITE_APP_URL } from '../config';

export const projectId =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WALLETCONNECT_PROJECT_ID) ||
  '31d2dd4ad4b424bb58d9de171774869b';

export const networks: [typeof polygon, ...any[]] = [polygon];

export const metadata = {
  name: 'NEXO PAY',
  description: 'Pague qualquer Pix com liquidação em criptoativos',
  url: VITE_APP_URL,
  icons: [`${VITE_APP_URL}/pwa-192x192.png`],
};

/**
 * Cria transporte com fallback para múltiplos RPCs.
 * retryCount: 2 (tenta 3 vezes no total), timeout: 8000ms por tentativa.
 */
function createFallbackTransport(rpcUrls: string[]): Transport {
  const transports = rpcUrls.map(url => http(url, { retryCount: 2, timeout: 8_000 }));
  return fallback(transports);
}

const polygonChainConfig = CHAINS[POLYGON_CHAIN_ID];
const polygonRpcTransport = createFallbackTransport(polygonChainConfig.rpcUrls);

export const wagmiAdapter = new WagmiAdapter({
  projectId,
  networks,
  transports: {
    [POLYGON_CHAIN_ID]: polygonRpcTransport,
  },
});

export const appKit = createAppKit({
  adapters: [wagmiAdapter],
  networks,
  projectId,
  metadata,
  themeMode: 'dark',
  themeVariables: {
    '--w3m-accent': '#00DC82',
    '--w3m-color-mix': '#0A0A0C',
    '--w3m-color-mix-strength': 40,
    '--w3m-border-radius-master': '18px',
  },
  features: {
    analytics: false,
    email: ENABLE_SOCIAL_LOGIN,
    socials: ENABLE_SOCIAL_LOGIN ? ['google', 'x', 'apple', 'discord'] : [],
    emailShowWallets: true,
  },
});

export const wagmiConfig = wagmiAdapter.wagmiConfig;
