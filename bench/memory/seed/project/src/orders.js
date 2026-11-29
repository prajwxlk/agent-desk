import { menuItem } from "./menu.js";

export function createOrder(customerName) {
  return { customerName, lines: [] };
}

export function addLine(order, code, quantity = 1) {
  order.lines.push({ code, quantity });
  return order;
}

export function orderTotal(order) {
  return order.lines.reduce((sum, line) => sum + menuItem(line.code).pricePence * line.quantity, 0);
}
