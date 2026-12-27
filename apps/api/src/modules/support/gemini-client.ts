import { GoogleGenAI } from '@google/genai';

export const GEMINI = Symbol('GEMINI');
export const ANSWER_LIMIT = Symbol('ANSWER_LIMIT');

/** For the position of the rider and all requests to Gemini together (master plan §16.3). */
export const ANSWER_LIMIT_MS = 8_000;

const GEMINI_URL = 'https://generativelanguage.googleapis.com';

/**
 * Nothing without a key. Every setting is given here, because the SDK would otherwise read it from
 * GOOGLE_... variables, which could send the questions to another address.
 */
export function createGemini(apiKey: string | undefined, baseUrl = GEMINI_URL): GoogleGenAI | null {
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    enterprise: false,
    apiVersion: 'v1beta',
    // Given too, because the SDK would otherwise look for internals of Node, which Jest does not have.
    httpOptions: { baseUrl, fetch },
  });
}
