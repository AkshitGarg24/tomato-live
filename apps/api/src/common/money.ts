// Money is stored as whole paise and shown in JSON as rupees (D15).

/** Rounds, because for example 19.99 * 100 is 1998.9999999999998. */
export function toPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export function toRupees(paise: number): number {
  return paise / 100;
}
