export type QuestionType = 'WHERE_IS_MY_ORDER' | 'WHY_LATE' | 'OTHER';

// Whole words, so that "chocolate" does not contain "late".
const WHY_LATE = /\b(?:late|later|delay|delayed|slow|why|long)\b/i;
const WHERE_IS_MY_ORDER = /\b(?:where|status|when|track|eta|arrive)\b/i;

/** What the caller wants to know (master plan §16.3). */
export function questionTypeOf(question: string): QuestionType {
  if (WHY_LATE.test(question)) return 'WHY_LATE';
  return WHERE_IS_MY_ORDER.test(question) ? 'WHERE_IS_MY_ORDER' : 'OTHER';
}
