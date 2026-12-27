import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import type { Interactions } from '@google/genai';

export interface GeminiRequest {
  model: string;
  store: boolean;
  system_instruction: string;
  tools: Record<string, unknown>[];
  input: Interactions.Step[];
  generation_config: Record<string, unknown>;
}

type Reply = (response: ServerResponse, request: GeminiRequest) => void;

/** A local HTTP server in place of Google. Each request gets the next reply, the last one repeats. */
export class FakeGemini {
  readonly requests: GeminiRequest[] = [];
  /** The path and the key of each request. */
  readonly calls: { path?: string; key?: string }[] = [];
  /** How many requests the client has given up. */
  cancelled = 0;
  private replies: Reply[] = [];
  private readonly server: Server;

  constructor() {
    this.server = createServer((request, response) => void this.handle(request, response));
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  /** Also forgets what has happened so far. */
  willReply(...replies: Reply[]): void {
    this.requests.length = 0;
    this.calls.length = 0;
    this.cancelled = 0;
    this.replies = replies;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.on('close', () => {
      if (!response.writableEnded) this.cancelled++;
    });
    this.calls.push({ path: request.url, key: request.headers['x-goog-api-key'] as string });
    const body = (await json(request)) as GeminiRequest;
    this.requests.push(body);
    const reply = this.replies[Math.min(this.requests.length, this.replies.length) - 1];
    if (!reply) throw new Error('The fake Gemini has no reply');
    reply(response, body);
  }
}

const send = (response: ServerResponse, status: number, body: object, headers = {}) =>
  void response
    .writeHead(status, { 'content-type': 'application/json', ...headers })
    .end(JSON.stringify(body));

/** Any steps, as Google sends them. */
export const steps =
  (status: string, ...list: object[]): Reply =>
  (response) =>
    send(response, 200, { id: '', object: 'interaction', status, steps: list });

export const thought = (signature: string) => ({ type: 'thought', signature });

export const callOf = (name: string, id = `call-${name}`) => ({
  type: 'function_call',
  id,
  name,
  arguments: {},
});

/** Calls these tools. */
export const calls = (...names: string[]): Reply =>
  steps('requires_action', thought('signed'), ...names.map((name) => callOf(name)));

const output = (text: string) => ({ type: 'model_output', content: [{ type: 'text', text }] });

export const says = (text: string, status = 'completed'): Reply => steps(status, output(text));

export const fails =
  (status: number, headers?: Record<string, string>): Reply =>
  (response) =>
    send(response, status, { error: { code: status, message: 'SECRET of Google' } }, headers);

export const sendsNoJson: Reply = (response) =>
  void response.writeHead(200, { 'content-type': 'application/json' }).end('<html>');

export const cutsConnection: Reply = (response) => void response.socket!.destroy();

export const isSilent: Reply = () => undefined;

/** What the tools have returned, by name. */
export function toolResults({ input }: GeminiRequest): Record<string, unknown> {
  const results: Record<string, unknown> = {};
  for (const step of input) {
    if (step.type !== 'function_result') continue;
    const [content] = step.result as { text: string }[];
    results[step.name!] = JSON.parse(content!.text);
  }
  return results;
}
