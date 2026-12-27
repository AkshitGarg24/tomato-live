import { minutesIn, type SupportFacts } from './support-facts';

// Master plan §16.5. In doubt, an answer is rejected: the caller then gets our own answer.

interface StatusPhrase {
  words: RegExp;
  /** "It is ready": true right now. */
  now: (facts: SupportFacts) => boolean;
  /** "It was ready": true at some time. */
  before: (facts: SupportFacts) => boolean;
  /** Describes the present even without "is". */
  isAlwaysPresent?: boolean;
}

/** Whole words. The text has only single spaces. */
const phrase = (words: string) => new RegExp(`(?<=^| )(?:${words})(?= |$)`, 'g');

const always = () => true;
const isPaid = ({ paymentStatus }: SupportFacts) => paymentStatus !== 'PENDING';
const isRefunded = ({ paymentStatus }: SupportFacts) => paymentStatus === 'REFUNDED';
const hasStatus =
  (status: SupportFacts['status']) =>
  (facts: SupportFacts): boolean =>
    facts.status === status;
const isAfter =
  (step: keyof SupportFacts['minutesSince']) =>
  ({ minutesSince }: SupportFacts): boolean =>
    minutesSince[step] !== null;

const STATUS_PHRASES: StatusPhrase[] = [
  {
    words: phrase("placed|(?:we|we've|the restaurant)(?: have| has)? received (?:your|the) order"),
    now: hasStatus('PLACED'),
    before: always,
  },
  {
    words: phrase('waiting for (?:(?:the|your) )?payment'),
    now: hasStatus('PLACED'),
    before: hasStatus('PLACED'),
    isAlwaysPresent: true,
  },
  { words: phrase('unpaid'), now: hasStatus('PLACED'), before: hasStatus('PLACED') },
  {
    words: phrase('paid|payment (?:(?:is|was|has|has been) )?(?:received|confirmed|succeeded)'),
    now: isPaid,
    before: isPaid,
  },
  {
    // "Payment confirmed" is the phrase above.
    words: phrase('accepted|(?<!payment (?:(?:is|was|has|has been) )?)confirmed'),
    now: hasStatus('ACCEPTED'),
    before: isAfter('paid'),
  },
  {
    words: phrase('preparing'),
    now: hasStatus('ACCEPTED'),
    before: isAfter('paid'),
    isAlwaysPresent: true,
  },
  {
    words: phrase('being prepared|cooking|being cooked|in the kitchen'),
    now: hasStatus('ACCEPTED'),
    before: isAfter('paid'),
  },
  { words: phrase('ready'), now: hasStatus('READY'), before: isAfter('ready') },
  {
    words: phrase('(?:looking|searching) for (?:a|another) rider'),
    now: ({ status, rider }) => status === 'READY' && !rider,
    before: isAfter('ready'),
    isAlwaysPresent: true,
  },
  {
    words: phrase(
      'picked up|picked (?:it|your order|the order) up|collected|left the restaurant|' +
        'handed over to (?:the|your) rider',
    ),
    now: hasStatus('PICKED_UP'),
    before: isAfter('pickedUp'),
  },
  {
    words: phrase(
      'on (?:the|its|his|her|their) way|out for delivery|in transit|heading to you|dispatched',
    ),
    now: hasStatus('PICKED_UP'),
    before: isAfter('pickedUp'),
  },
  {
    words: phrase(
      'delivered|arrived|dropped off|completed|at your door|handed over to you|' +
        "(?:you|you've|you have) received",
    ),
    now: hasStatus('DELIVERED'),
    before: hasStatus('DELIVERED'),
  },
  { words: phrase('cancell?ed'), now: hasStatus('CANCELLED'), before: hasStatus('CANCELLED') },
  { words: phrase('refunded'), now: isRefunded, before: isRefunded },
];

const ON_TIME = phrase('on time|on schedule');
const LATE = phrase('late|delay|delays|delayed');

const PART_ENDS = /[.!?;,\n]|\b(?:but|and|because|so|while)\b/;
// How many words before a phrase can change its meaning.
const WINDOW = 4;

const NEGATIONS = new Set(['not', 'never', 'no', 'cannot', 'without']);
const NOT_YET = new Set(['will', 'should', 'can', 'may', 'be', 'to']);
const CONDITIONS = new Set(['once', 'when', 'if', 'until', 'before']);
const PRESENT = new Set(['is', 'are', 'now', 'currently', 'still']);
const PAST = new Set(['was', 'were', 'been']);
const VERBS = new Set(['is', 'are', 'was', 'were', 'has', 'have']);

const isNegation = (word: string) => NEGATIONS.has(word) || word.endsWith("n't");
const isNotYet = (word: string) => isNegation(word) || NOT_YET.has(word) || word.endsWith("'ll");
const isVerb = (word: string) => VERBS.has(word) || word.endsWith("'s");

// Together with the words of the phrases, a name of only these words could be a sentence.
const ORDINARY_WORDS =
  'a about ago all already an at been being by currently for from has have he her his i in is it ' +
  'just my now of order our rider she still the their they this to us was we were with you your';
const PHRASE_WORDS =
  'placed received restaurant waiting payment unpaid paid confirmed succeeded accepted preparing ' +
  'prepared cooking cooked kitchen ready looking searching another picked up collected left handed ' +
  'over on its way out delivery transit heading dispatched delivered arrived dropped off completed ' +
  'door cancelled canceled refunded time schedule late delay delays delayed minute minutes min mins ' +
  'hour hours not never no without';
const SENTENCE_WORDS = new Set(`${ORDINARY_WORDS} ${PHRASE_WORDS}`.split(' '));

const UNITS = (
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen ' +
  'sixteen seventeen eighteen nineteen'
).split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const NUMBER_WORDS = new RegExp(
  `\\b(?:(${TENS.join('|')})(?:[ -](${UNITS.slice(1, 10).join('|')}))?|(${UNITS.join('|')}))\\b`,
  'g',
);
const NUMBER = '\\d+(?:[.,]\\d+)?';
// Also both ends of "5 to 10 minutes".
const MINUTES = new RegExp(
  `(?:(${NUMBER}) ?(?:-|–|—|to|or) ?)?(${NUMBER})[ -]?(?:more )?(?:minutes?|mins?)\\b`,
  'g',
);
const HOURS = /\b(?:hours?|hrs?)\b/;

/** The first words of the answer that do not fit the facts, or nothing. */
export function checkAnswer(answer: string, facts: SupportFacts): string | undefined {
  const text = withoutNames(straighten(answer), facts);
  const foreign = /(?!\p{Script=Latin})\p{L}/u.exec(text);
  if (foreign) return foreign[0];

  for (const part of text.split(PART_ENDS)) {
    const words = part.match(/[\p{L}\p{N}']+/gu)?.join(' ') ?? '';
    const wrong = wrongStatus(words, facts) ?? wrongLateness(words, facts);
    if (wrong) return wrong;
  }
  return wrongMinutes(text, facts);
}

function wrongStatus(part: string, facts: SupportFacts): string | undefined {
  for (const { words, now, before, isAlwaysPresent } of STATUS_PHRASES) {
    for (const match of part.matchAll(words)) {
      const previous = wordsBefore(part, match.index);
      const next = part.slice(match.index + match[0].length + 1);
      if (hasNotHappened(previous) || isAboutPickup(match[0], next)) continue;

      const isPresent = isAlwaysPresent
        ? !previous.some((word) => word === 'was' || word === 'were')
        : previous.some((word) => PRESENT.has(word) || word.endsWith("'s")) &&
          !previous.some((word) => PAST.has(word));
      if (!(isPresent ? now : before)(facts)) return match[0];
    }
  }
  return undefined;
}

/** "Not late" says "on time", and "not on time" says "late". */
function wrongLateness(part: string, { status, isLate }: SupportFacts): string | undefined {
  for (const [words, saysLate] of [
    [LATE, true],
    [ON_TIME, false],
  ] as const) {
    for (const match of part.matchAll(words)) {
      const isNegated = applies(isNegation, wordsBefore(part, match.index));
      // A cancelled order is neither.
      if (status === 'CANCELLED' || (saysLate !== isNegated) !== isLate) return match[0];
    }
  }
  return undefined;
}

function wrongMinutes(text: string, facts: SupportFacts): string | undefined {
  const hours = HOURS.exec(text);
  if (hours) return hours[0];

  const allowed = minutesIn(facts);
  for (const match of withDigits(text).matchAll(MINUTES)) {
    const numbers = [match[1], match[2]].filter((number) => number !== undefined);
    if (!numbers.every((number) => allowed.has(Number(number.replace(',', '.'))))) return match[0];
  }
  return undefined;
}

const wordsBefore = (part: string, index: number) =>
  part.slice(0, index).split(' ').filter(Boolean).slice(-WINDOW);

function hasNotHappened(previous: string[]): boolean {
  if (applies(isNotYet, previous)) return true;
  // "Once your order is ready", but not "when I looked it was ready".
  return (
    previous.some((word) => CONDITIONS.has(word)) &&
    !previous.some((word) => ['was', 'were', 'has', 'have'].includes(word))
  );
}

/** Not in "I can confirm it was delivered": after a verb, a new statement begins. */
function applies(isSuch: (word: string) => boolean, previous: string[]): boolean {
  const last = previous.findLastIndex(isSuch);
  return last !== -1 && !previous.slice(last + 1).some(isVerb);
}

/** The rider is on the way to the restaurant, or has arrived there. */
const isAboutPickup = (words: string, next: string) =>
  /way$|^arrived$/.test(words) &&
  /^(?:(?:to|at|towards) (?:the|your) restaurant|to (?:pick|collect))\b/.test(next);

/** In lowercase, with simple apostrophes and spaces. */
const straighten = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘ʼ]/g, "'")
    .replace(/[^\S\n]+/g, ' ');

/**
 * "Ready Steady Pizza" says nothing about the order. But a customer can call an item "your order was
 * delivered", so names that could be a sentence stay.
 */
function withoutNames(text: string, { restaurant, items, rider }: SupportFacts): string {
  const names = [
    [restaurant, 'the restaurant'],
    ...(rider ? [[rider.name, 'the rider']] : []),
    ...items.map(({ name }) => [name, ' ']),
  ].map(([name, replacement]) => [straighten(name!), replacement!] as const);
  return (
    names
      .filter(([name]) => !couldBeSentence(name))
      // A long name can contain a short one.
      .sort(([a], [b]) => b.length - a.length)
      .reduce(
        (rest, [name, replacement]) =>
          rest.replace(
            new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, 'gu'),
            replacement,
          ),
        text,
      )
  );
}

const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

const couldBeSentence = (name: string) =>
  (name.match(/[\p{L}\p{N}']+/gu) ?? []).every(
    (word) => SENTENCE_WORDS.has(word) || /^\d+$/.test(word),
  );

/** "Five minutes" becomes "5 minutes". */
const withDigits = (text: string) =>
  text
    .replace(/\bless than a minute\b/g, '0 minutes')
    .replace(/\ba minute\b/g, '1 minute')
    .replace(NUMBER_WORDS, (_words, tens?: string, unit?: string, small?: string) =>
      String(
        small
          ? UNITS.indexOf(small)
          : (TENS.indexOf(tens!) + 2) * 10 + (unit ? UNITS.indexOf(unit) : 0),
      ),
    );
