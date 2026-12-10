/**
 * @param {(from: string, to: string) => Promise<number>} fetchRate Asks the rate provider.
 */
export function createConverter(fetchRate) {
  return async function convert(amount, from, to) {
    if (from === to) return amount;
    return amount * (await fetchRate(from, to));
  };
}
