// Global setup - runs before any test files are imported
// This ensures Response constructor is available for all tests

export default async function globalSetup() {
  if (typeof globalThis.Response === 'undefined') {
    // @ts-ignore - Response is available in Node 18+ but just in case
    globalThis.Response = class Response {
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
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      }

      async blob(): Promise<Blob> {
        return new Blob([typeof this.body === 'string' ? this.body : JSON.stringify(this.body)]);
      }

      async arrayBuffer(): Promise<ArrayBuffer> {
        const text = await this.text();
        return new TextEncoder().encode(text).buffer;
      }

      static error(): Response {
        return new Response(null, { status: 500, statusText: 'Internal Server Error' });
      }

      static redirect(url: string, status: number = 302): Response {
        return new Response(null, { status, headers: { Location: url } });
      }
    };
  }
}