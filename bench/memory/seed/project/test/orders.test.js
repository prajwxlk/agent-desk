import { test } from "node:test";
import assert from "node:assert/strict";
import { addLine, createOrder, orderTotal } from "../src/orders.js";
import { lineTotal, sumPence } from "../src/pricing.js";

test("an order adds up its lines", () => {
  const order = createOrder("Sam");
  addLine(order, "LAT", 2);
  addLine(order, "CRO");
  assert.equal(orderTotal(order), 2 * 340 + 260);
});

test("money helpers work in pence", () => {
  assert.equal(lineTotal(330, 3), 990);
  assert.equal(sumPence([100, 250, 5]), 355);
});
