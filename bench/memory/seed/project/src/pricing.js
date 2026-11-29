// Money helpers. Every amount is whole pence.

export function lineTotal(pricePence, quantity) {
  return pricePence * quantity;
}

export function sumPence(amounts) {
  return amounts.reduce((sum, amount) => sum + amount, 0);
}
