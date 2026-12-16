# Backend do NEXXO PAY (MVP)

O frontend nunca deve decidir se um Pix foi pago, nem aceitar um endereço de carteira como identidade sem prova criptográfica. A API usa uma assinatura da carteira para criar uma sessão curta e armazena o estado operacional no PostgreSQL.

## Modelo de Sessão

**A sessão (JWT) só identifica o usuário, nunca autoriza gasto.**
Qualquer operação que mova ativos (débito de USDC/USDT/ETH) exigirá uma assinatura EIP-712 própria, com o valor explícito, gerada pela carteira do usuário no momento da confirmação do pagamento. O JWT apenas prova "quem é" o usuário autenticado.

- JWT HS256, expiração 30 minutos (configurável via `JWT_EXPIRY_SECONDS` = 1800s)
- Claims: `sub` (userId), `wallet` (endereço checksum), `iss: nexxo-pay`, `aud: nexxo-pay-frontend`, `jti`, `iat`, `exp`
- Header: `Authorization: Bearer <token>`
- Rate limits:
  - `POST /api/auth/challenge`: 10 req/min por IP + 5 req/min por endereço
  - `POST /api/auth/verify`: 20 req/min por IP
  - `GET /api/me/overview`: 60 req/min por usuário
  - Default: 100 req/min por IP

## O que persiste

- `users` e `wallets`: a identidade é vinculada ao endereço Polygon, não ao e-mail declarado pelo navegador. Wallet é único por `(chain_id, lower(address))` e **nunca** reatribuído a outro usuário.
- `auth_nonces`: desafios de uso único e curta duração (5 min) para evitar replay. Inclui `message_hash` (SHA-256 da mensagem SIWE exata) para detectar tampering.
- `payments` e `payment_events`: histórico/auditoria da máquina de estados com trigger `payment_transition_allowed`.
- `asset_positions`: cache de saldos observados. O débito só pode usar saldo confirmado on-chain.
- `rate_limits`: janela deslizante para proteção contra abuso (chave composta `key:window_start`).
- `auth_audit`: log de tentativas de login (sucesso/falha) com IP hasheado (SHA-256 com salt do JWT_SECRET) e user-agent.
- `audit_log`: auditoria genérica de ações sensíveis.
- `schema_migrations`: controle de migrações idempotentes aplicadas.

## Provisionamento

1. Crie um banco PostgreSQL no Neon e guarde a URL em `DATABASE_URL` na Vercel.
2. Execute as migrações 0001 e 0002 no console SQL do banco (são idempotentes e podem ser rodadas múltiplas vezes sem erro).
3. Gere um segredo aleatório de pelo menos 32 caracteres para `NEXXO_JWT_SECRET`.
4. Defina `NEXXO_APP_ORIGIN` como a URL final do app.
5. Defina `VITE_APP_URL` como a URL pública do frontend (ex: `https://nexxo-pay-3.vercel.app`).
6. Faça deploy e valide `GET /api/health`.

## Endpoints

| Método | Rota | Finalidade | Rate Limit |
| --- | --- | --- | --- |
| POST | `/api/auth/challenge` | Cria mensagem SIWE e nonce para assinatura da carteira. | 10 req/min/IP + 5 req/min/addr |
| POST | `/api/auth/verify` | Valida a assinatura SIWE, cria/recupera o usuário e retorna sessão JWT. | 20 req/min/IP |
| GET | `/api/me/overview` | Retorna perfil, posições já indexadas e histórico do usuário autenticado. | 60 req/min/user |
| GET | `/api/health` | Verificação de disponibilidade sem dados sensíveis. | 100 req/min/IP |

### Detalhes dos Endpoints

#### POST /api/auth/challenge
**Body:** `{ "address": "0x..." }`
**Validações:** endereço checksum válido, método POST obrigatório.
**Resposta 200:** `{ "message": "...", "nonce": "...", "expiresAt": "...", "chainId": 137 }`
**Resposta 400:** `{ "error": "Endereço de carteira inválido." }`
**Resposta 405:** `{ "error": "Método não permitido." }`
**Resposta 429:** `{ "error": "Muitas requisições. Tente novamente mais tarde.", "retryAfter": 45 }` + headers `X-RateLimit-*`, `Retry-After`

#### POST /api/auth/verify
**Body:** `{ "message": "...", "signature": "0x...", "address": "0x..." }`
**Validações:**
- Mensagem SIWE com domínio, URI, chainId (137), statement exato, versão "1", nonce, issuedAt ≤ now, expirationTime > now
- Nonce não consumido, não expirado, pertence ao endereço
- `message_hash` confere com SHA-256 da mensagem recebida (anti-tampering)
- Assinatura válida para o endereço (via `viem.verifyMessage`)
- Endereço na mensagem confere com o assinado
**Resposta 200:** `{ "token": "eyJ...", "expiresIn": 1800 }`
**Resposta 400:** `{ "error": "Nonce inválido, já consumido, expirado ou mensagem alterada." }` / `{ "error": "Assinatura inválida." }` / `{ "error": "Mensagem SIWE expirada." }`
**Resposta 401:** `{ "error": "Assinatura inválida." }`
**Resposta 429:** `{ "error": "Muitas requisições. Tente novamente mais tarde.", "retryAfter": 45 }` + headers `X-RateLimit-*`, `Retry-After`

#### GET /api/me/overview
**Header:** `Authorization: Bearer <jwt>`
**Validações:** JWT válido, não expirado, issuer/audience corretos, claims obrigatórias presentes (`sub`, `wallet`, `jti`).
**Resposta 200:** `{ "profile": { "id": "...", "display_name": null, "wallet_address": "0x..." }, "positions": [...], "activities": [...] }`
**Resposta 401:** `{ "error": "Token expirado." }` / `{ "error": "Audience inválida." }` / `{ "error": "Issuer inválido." }` / `{ "error": "Assinatura do token inválida." }` / `{ "error": "Algoritmo não permitido." }` / `{ "error": "Sessão inválida ou expirada." }`
**Resposta 429:** `{ "error": "Muitas requisições. Tente novamente mais tarde.", "retryAfter": 45 }` + headers `X-RateLimit-*`, `Retry-After`

#### GET /api/health
**Resposta 200:** `{ "status": "ok", "timestamp": "..." }`

## Próximas integrações obrigatórias

1. O cliente assina o challenge com a carteira e envia o JWT em `Authorization: Bearer`.
2. Um indexador consulta USDC, USDT e ETH de cada carteira e atualiza `asset_positions`.
3. O `PaymentService` passa a criar e acompanhar pagamentos pela API; o PSP só é chamado após a confirmação on-chain.
4. Relatórios são gerados a partir de `payments` e `payment_events`, não de dados da interface.

## Limitações Conhecidas

1. **Sem revogação de sessão em tempo real**: JWTs são stateless; não há blacklist server-side. Se um token for comprometido, permanece válido até expirar (30 min). Mitigação: rotação de `NEXXO_JWT_SECRET` invalida todos os tokens ativos.

2. **Rate limiting por IP pode afetar usuários atrás de NAT/CGNAT**: Usuários corporativos ou móveis compartilham IP. Mitigação: limits por endereço de carteira no `challenge`, e por `user_id` no `overview`.

3. **Sem WAF ou proteção DDoS avançada**: Dependemos apenas de rate limiting na aplicação. Para produção, recomenda-se Cloudflare/ Vercel Edge Network.

4. **IP hashing usa salt derivado do JWT_SECRET**: Se o segredo for rotacionado, hashes antigos não podem ser comparados. Aceitável pois `auth_audit` é append-only.

5. **SIWE message hash verification**: Requer que o cliente envie a mensagem EXATA recebida do challenge. Qualquer modificação (espaços, encoding) falha. Testado com viem/wagmi/AppKit.

6. **Sem monitoramento de anomalias de comportamento**: Não há ML/heurística para detectar padrões suspeitos (ex: login de novas geografias). Futuro: integrar com ferramenta de SIEM.

7. **Migração de banco não testada em produção real**: Migrações 0001/0002 são idempotentes mas não foram validadas em base Neon de produção com dados existentes.

8. **Frontend em modo DEMO**: `DEMO_MODE=true` e `SERVICES_MODE='mock'` no código. Para produção, alterar para `false` e `'real'` respectivamente.

9. **Sem testes de carga/estresse**: Rate limits configurados mas não validados sob carga real.

10. **Dependência de RPCs públicos Polygon**: Sem SLA. Para produção, contratar provedor dedicado (Alchemy, QuickNode, etc.).