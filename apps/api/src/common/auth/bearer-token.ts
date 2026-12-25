import { Request } from 'express';

/** The token from "Authorization: Bearer <token>". Tokens in the URL are never accepted (D34). */
export function bearerToken(req: Request): string | undefined {
  return /^Bearer (.+)$/i.exec(req.get('Authorization') ?? '')?.[1];
}
