#!/usr/bin/env node
/**
 * NEXXO PAY — Auth Smoke Test
 *
 * Tests the complete authentication flow against a running server:
 * 1. Creates a local viem account
 * 2. Requests a SIWE challenge
 * 3. Signs the challenge
 * 4. Verifies the signature and gets JWT
 * 5. Calls GET /api/me/overview with the JWT
 *
 * Usage:
 *   npx tsx scripts/auth-smoke.ts [baseUrl]
 *
 * Default baseUrl: http://localhost:3000
 */

import { createWalletClient, custom, getAddress, privateKeyToAccount } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { generatePrivateKey } from 'viem/accounts';

// Configuration
const BASE_URL = process.argv[2] || 'http://localhost:3000';
const CHAIN_ID = 137;
const STATEMENT = 'Entrar no NEXXO PAY. Esta assinatura não autoriza nenhum pagamento.';

interface SiweMessage {
  domain: string;
  uri: string;
  address: string;
  statement: string;
  version: string;
  chainId: number;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}

function log(message: string, data?: unknown): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${message}`, data ? JSON.stringify(data, null, 2) : '');
}

function logError(message: string, error: unknown): void {
  const timestamp = new Date().toISOString();
  console.error(`[${timestamp}] ❌ ${message}`, error);
}

async function fetchJson(url: string, options: RequestInit = {}): Promise<{ status: number; data: any }> {
  const response = await fetch(url, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...options.headers,
    },
  });

  let data: any;
  try {
    data = await response.json();
  } catch {
    data = await response.text();
  }

  return { status: response.status, data };
}

async function main(): Promise<void> {
  log('🚀 Starting NEXXO PAY Auth Smoke Test');
  log(`Base URL: ${BASE_URL}`);

  try {
    // Step 1: Generate a local account
    log('📝 Step 1: Generating local account...');
    const privateKey = generatePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const address = getAddress(account.address);
    log('Account created', { address });

    // Step 2: Request SIWE challenge
    log('📝 Step 2: Requesting SIWE challenge...');
    const challengeResponse = await fetchJson(`${BASE_URL}/api/auth/challenge`, {
      method: 'POST',
      body: JSON.stringify({ address }),
    });

    if (challengeResponse.status !== 200) {
      throw new Error(`Challenge failed: ${challengeResponse.status} ${JSON.stringify(challengeResponse.data)}`);
    }

    const { message: siweMessage, nonce, expiresAt } = challengeResponse.data;
    log('Challenge received', { nonce, expiresAt });

    // Validate challenge response structure
    if (!siweMessage || !nonce || !expiresAt) {
      throw new Error('Invalid challenge response structure');
    }

    // Step 3: Sign the SIWE message
    log('📝 Step 3: Signing SIWE message...');
    const walletClient = createWalletClient({
      account,
      chain: {
        id: CHAIN_ID,
        name: 'Polygon',
        nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
        rpcUrls: { default: { http: ['http://localhost:8545'] } },
      },
      transport: custom({
        async request() { return ''; }
      }),
    });

    const messageString = JSON.stringify(siweMessage);
    const signature = await walletClient.signMessage({
      account,
      message: messageString,
    });
    log('Message signed', { signature: signature.slice(0, 20) + '...' });

    // Step 4: Verify signature and get JWT
    log('📝 Step 4: Verifying signature and obtaining JWT...');
    const verifyResponse = await fetchJson(`${BASE_URL}/api/auth/verify`, {
      method: 'POST',
      body: JSON.stringify({
        message: siweMessage,
        signature,
        address,
      }),
    });

    if (verifyResponse.status !== 200) {
      throw new Error(`Verify failed: ${verifyResponse.status} ${JSON.stringify(verifyResponse.data)}`);
    }

    const { token, expiresIn } = verifyResponse.data;
    log('JWT obtained', { token: token.slice(0, 50) + '...', expiresIn });

    if (!token || !expiresIn) {
      throw new Error('Invalid verify response structure');
    }

    // Step 5: Call GET /api/me/overview with JWT
    log('📝 Step 5: Calling GET /api/me/overview with JWT...');
    const overviewResponse = await fetchJson(`${BASE_URL}/api/me/overview`, {
      method: 'GET',
      headers: {
        'authorization': `Bearer ${token}`,
      },
    });

    if (overviewResponse.status !== 200) {
      throw new Error(`Overview failed: ${overviewResponse.status} ${JSON.stringify(overviewResponse.data)}`);
    }

    const overview = overviewResponse.data;
    log('Overview received', overview);

    // Validate overview structure (me/overview returns profile, positions, activities)
    if (!overview.profile || !overview.positions || !overview.activities) {
      throw new Error('Invalid overview response structure');
    }

    log('✅ All tests passed! Auth flow working correctly.');
    log('Summary:', {
      address,
      userId: overview.profile.id,
      walletAddress: overview.profile.wallet_address,
      positionCount: overview.positions.length,
      activityCount: overview.activities.length,
      tokenExpiry: expiresIn,
    });

    process.exit(0);
  } catch (error) {
    logError('Auth smoke test failed', error);
    process.exit(1);
  }
}

main();