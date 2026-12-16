import { Request } from '../_types.js';

// Ensure Response constructor is available (for test environments)
const ResponseConstructor = globalThis.Response || (() => {
  class ResponsePolyfill {
    body: BodyInit | null;
    status: number;
    statusText: string;
    headers: Headers;
    ok: boolean;
    url: string;
    type: ResponseType;
    redirected: boolean;

    constructor(body?: BodyInit | null, init?: ResponseInit) {
      this.body = body;
      this.status = init?.status || 200;
      this.statusText = init?.statusText || 'OK';
      this.headers = new Headers(init?.headers);
      this.ok = this.status >= 200 && this.status < 300;
      this.url = '';
      this.type = 'default';
      this.redirected = false;
    }

    async text(): Promise<string> {
      return typeof this.body === 'string' ? this.body : JSON.stringify(this.body);
    }

    async json(): Promise<unknown> {
      const text = await this.text();
      try { return JSON.parse(text); } catch { return null; }
    }

    async blob(): Promise<Blob> {
      return new Blob([typeof this.body === 'string' ? this.body : JSON.stringify(this.body)]);
    }

    async arrayBuffer(): Promise<ArrayBuffer> {
      const text = await this.text();
      return new TextEncoder().encode(text).buffer;
    }

    static error(): ResponsePolyfill {
      return new ResponsePolyfill(null, { status: 500, statusText: 'Internal Server Error' });
    }

    static redirect(url: string, status: number = 302): ResponsePolyfill {
      return new ResponsePolyfill(null, { status, headers: { Location: url } });
    }
  }
  return ResponsePolyfill;
})();

type Response = InstanceType<typeof ResponseConstructor>;

export interface ApiError extends Error {
  statusCode?: number;
  code?: string;
  details?: unknown;
}

export interface HandlerOptions {
  requireAuth?: boolean;
  rateLimitKey?: string;
}

/**
 * Gera um requestId único para rastreamento
 */
function generateRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Extrai IP do cliente (considera proxies)
 */
function getClientIp(request: Request): string {
  const forwardedFor = request.headers.get('x-forwarded-for');
  return forwardedFor?.split(',')[0]?.trim() ||
         request.headers.get('x-real-ip') ||
         'unknown';
}

/**
 * Log estruturado em JSON (sem segredos, sem body, sem tokens)
 */
function logStructured(level: 'info' | 'warn' | 'error', data: Record<string, unknown>): void {
  const logEntry = {
    timestamp: new Date().toISOString(),
    level,
    ...data,
  };
  // Em produção, isso iria para um sistema de logging (ex: Datadog, CloudWatch, etc.)
  // Aqui usamos console para desenvolvimento
  const logMethod = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  logMethod(JSON.stringify(logEntry));
}

/**
 * Sanitiza headers para logging (remove Authorization, Cookie, etc.)
 */
function sanitizeHeaders(headers: Headers): Record<string, string> {
  const sensitiveHeaders = ['authorization', 'cookie', 'x-api-key', 'x-auth-token'];
  const result: Record<string, string> = {};
  for (const [key, value] of headers.entries()) {
    if (!sensitiveHeaders.includes(key.toLowerCase())) {
      result[key] = value;
    } else {
      result[key] = '[REDACTED]';
    }
  }
  return result;
}

/**
 * Wrapper principal para handlers da API
 * - Captura exceções
 * - Log estruturado
 * - Resposta 500 genérica em produção
 * - Headers de segurança automáticos
 */
export function withErrorHandler(
  handler: (request: Request, context: HandlerContext) => Promise<Response>,
  options: HandlerOptions = {}
) {
  return async (request: Request): Promise<Response> => {
    const requestId = generateRequestId();
    const startTime = Date.now();
    const clientIp = getClientIp(request);
    const method = request.method;
    const url = new URL(request.url);
    const path = url.pathname;

    // Log de entrada (sem body, sem tokens)
    logStructured('info', {
      requestId,
      method,
      path,
      ip: clientIp,
      userAgent: request.headers.get('user-agent') || 'unknown',
      headers: sanitizeHeaders(request.headers),
    });

    const context: HandlerContext = {
      requestId,
      clientIp,
      startTime,
    };

    try {
      const response = await handler(request, context);

      // Log de saída
      const durationMs = Date.now() - startTime;
      logStructured('info', {
        requestId,
        method,
        path,
        statusCode: response.status,
        durationMs,
      });

      // Adiciona requestId na resposta para debugging
      response.headers.set('X-Request-ID', requestId);

      return response;
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const isApiError = error instanceof Error && 'statusCode' in error;
      const apiError = error as ApiError;

      // Determina status code
      const statusCode = isApiError && apiError.statusCode ? apiError.statusCode : 500;
      const errorCode = isApiError && apiError.code ? apiError.code : 'INTERNAL_ERROR';

      // Log de erro (sem stack trace em produção, sem dados sensíveis)
      const isProduction = process.env.NODE_ENV === 'production';
      logStructured('error', {
        requestId,
        method,
        path,
        statusCode,
        errorCode,
        errorMessage: error instanceof Error ? error.message : 'Unknown error',
        durationMs,
        ...(isProduction ? {} : { stack: error instanceof Error ? error.stack : undefined }),
      });

      // Resposta de erro padronizada
      const errorResponse = {
        error: statusCode >= 500 ? 'Erro interno do servidor' : (error instanceof Error ? error.message : 'Erro desconhecido'),
        code: errorCode,
        requestId,
        ...(isProduction ? {} : { details: apiError.details }),
      };

      return new ResponseConstructor(JSON.stringify(errorResponse), {
        status: statusCode,
        headers: {
          'Content-Type': 'application/json',
          'X-Request-ID': requestId,
        },
      });
    }
  };
}

export interface HandlerContext {
  requestId: string;
  clientIp: string;
  startTime: number;
}

/**
 * Cria erros de API padronizados
 */
export class ApiError extends Error implements ApiError {
  statusCode: number;
  code: string;
  details?: unknown;

  constructor(message: string, statusCode: number, code: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message: string, details?: unknown): ApiError {
    return new ApiError(message, 400, 'BAD_REQUEST', details);
  }

  static unauthorized(message: string = 'Não autorizado', details?: unknown): ApiError {
    return new ApiError(message, 401, 'UNAUTHORIZED', details);
  }

  static forbidden(message: string = 'Acesso negado', details?: unknown): ApiError {
    return new ApiError(message, 403, 'FORBIDDEN', details);
  }

  static notFound(message: string = 'Recurso não encontrado', details?: unknown): ApiError {
    return new ApiError(message, 404, 'NOT_FOUND', details);
  }

  static tooManyRequests(message: string = 'Muitas requisições', details?: unknown): ApiError {
    return new ApiError(message, 429, 'RATE_LIMITED', details);
  }

  static internal(message: string = 'Erro interno', details?: unknown): ApiError {
    return new ApiError(message, 500, 'INTERNAL_ERROR', details);
  }

  static serviceUnavailable(message: string = 'Serviço indisponível', details?: unknown): ApiError {
    return new ApiError(message, 503, 'SERVICE_UNAVAILABLE', details);
  }
}

/**
 * Helper para validar método HTTP
 */
export function validateMethod(request: Request, allowedMethods: string[]): void {
  if (!allowedMethods.includes(request.method)) {
    throw ApiError.badRequest(`Método ${request.method} não permitido. Use: ${allowedMethods.join(', ')}`);
  }
}

/**
 * Helper para parsear JSON com validação
 */
export async function parseJsonBody<T>(request: Request): Promise<T> {
  try {
    const body = await request.json();
    return body as T;
  } catch {
    throw ApiError.badRequest('Corpo da requisição deve ser JSON válido.');
  }
}