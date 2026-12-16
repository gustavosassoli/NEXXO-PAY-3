/**
 * NEXO PAY - Configurações da aplicação.
 */

// URL pública do frontend de produção (usada no SIWE message URI)
// Default: https://nexxo-pay-3.vercel.app
export const VITE_APP_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_URL) ||
  'https://nexxo-pay-3.vercel.app';

/**
 * Modo demonstração.
 * Quando false, remove:
 * - 'Simular leitura válida'
 * - 'Testar erro'
 * - Aviso demonstrativo do leitor
 * - Chips de pré-visualização de estados em Resultado
 * - Selo AMBIENTE DEMONSTRATIVO
 */
export const DEMO_MODE = true;

/**
 * Modo da câmera no leitor de QR Code:
 * - 'real': usa navigator.mediaDevices.getUserMedia com BarcodeDetector/jsQR.
 *           Oculta botões de simulação e a nota 'Protótipo demonstrativo'.
 * - 'simulated': exibe botões de simulação sem acessar câmera (comportamento W1).
 */
export const CAMERA_MODE: 'real' | 'simulated' = 'real';

/**
 * Modo dos serviços da camada de pagamento:
 * - 'mock': usa serviços simulados em memória (W6).
 * - 'real': pluga provedor Pix, backend e carteira Web3 real.
 */
export const SERVICES_MODE: 'mock' | 'real' = 'mock';

/**
 * Modo de consulta de saldo:
 * - 'chain': lê o saldo real do USDC nativo na Polygon via viem/RPC da blockchain (W7).
 * - 'mock': usa saldos estáticos mockados em memória.
 */
export const BALANCE_MODE: 'mock' | 'chain' = 'chain';

/**
 * Exibição do rodapé de diagnóstico técnico no leitor de QR Code.
 * Por padrão false, mantendo o visual fiel ao design original.
 */
export const SHOW_DIAGNOSTICS: boolean = false;

/**
 * Habilita login social (e-mail/socials) no Reown AppKit.
 * Mantido false no MVP: apenas conexão de carteira Web3.
 * Para reativar no futuro, mude para true.
 */
export const ENABLE_SOCIAL_LOGIN = false;

