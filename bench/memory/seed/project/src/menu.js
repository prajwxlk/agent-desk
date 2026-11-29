// The menu. Prices are whole pence.
export const MENU = [
  { code: "ESP", name: "Espresso", category: "coffee", pricePence: 220 },
  { code: "AME", name: "Americano", category: "coffee", pricePence: 280 },
  { code: "FWH", name: "Flat white", category: "coffee", pricePence: 330 },
  { code: "LAT", name: "Latte", category: "coffee", pricePence: 340 },
  { code: "CAP", name: "Cappuccino", category: "coffee", pricePence: 340 },
  { code: "MOC", name: "Mocha", category: "coffee", pricePence: 370 },
  { code: "TEA", name: "Pot of tea", category: "tea", pricePence: 250 },
  { code: "CRO", name: "Croissant", category: "food", pricePence: 260 },
  { code: "BAN", name: "Banana bread", category: "food", pricePence: 310 },
];

export function menuItem(code) {
  return MENU.find((item) => item.code === code);
}
