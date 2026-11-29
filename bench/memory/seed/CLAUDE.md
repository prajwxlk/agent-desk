# Bean There

Decisions made in earlier sessions. Follow them.

## Set up orders

- What should order ids look like? Order ids are `bt_` followed by 8 random lowercase hex characters, for example bt_3f9a12c0.
- How should we store when something happened, such as when an order was placed? Timestamps on records are Unix time in whole seconds (an integer), not milliseconds and not date strings.
- Should helpers that can fail throw errors? Helpers that can fail never throw. They return `{ ok: true, value }` on success and `{ ok: false, error: "<message for the customer>" }` on failure.
- Can an order id be used again after a refund? No. An order id is never reused, even after a full refund.
- Which statuses does an order go through? placed, brewing, ready, collected and cancelled, in that order.
- How are tables numbered? Tables are numbered from 1; table 0 means takeaway.
- How many lines may one order have? At most 30 lines per order; bigger orders go through catering.
- Where do customers' notes on an order go? In a `note` field on the order line, at most 140 characters.
- Should cancelled orders be deleted? Keep them with status cancelled; never delete an order.
- What happens to orders placed after closing time? Refuse them in the app and show the next opening time; never queue them for the morning.

## Pricing rules

- How should discounted prices round to whole pence? Round half down: below half a penny goes down, above half goes up, and exactly half goes down (112.5p becomes 112p).
- When a bill is split and does not divide evenly, who pays the leftover pence? Everyone pays the same whole-pence share, rounded down, and the last person also pays all of the leftover pence. Shares always add up exactly to the total.
- How many loyalty points does a purchase earn? One point for every full 50p of the order total, rounded down (a 1234p order earns 24 points).
- Do loyalty points expire? Yes, 12 months after they were earned.
- Does the staff discount stack with other discounts? Staff get 30% off, and it never stacks with any other discount.
- Are discount codes case-sensitive? No, discount codes are matched case-insensitively.
- Do menu prices include VAT? Yes, menu prices include VAT at 20%.
- How much is an extra espresso shot? 60p per extra shot, at most 4 extra shots per drink.
- Should the app suggest a tip? Tips are optional and never pre-selected.
- How are refunds paid? Refunds go back to the original payment method only, never as cash or store credit.

## Customer messages and receipts

- How should dates appear in text customers see? Dates shown to customers are day.month.year with dots and a two-digit day and month, for example 05.03.2026.
- How should prices be written for customers? Write prices as `GBP`, a space, and the amount in pounds with two decimals, for example GBP 3.50. Never use the £ sign: the receipt printer cannot print it.
- Should text messages to customers carry a sign-off? Every text message to a customer ends with the sign-off "— the Bean There team".
- How should customer names be saved? Trim the spaces and save names in UPPER CASE: the cup label printer only has capital letters.
- Which spelling do customer messages use? British spelling (colour, flavour, cancelled).
- How do staff names appear on receipts? First name only.
- What date format goes in log files? ISO 8601 in UTC, for example 2026-03-05T09:30:00Z.
- What happens to sold-out items on the menu? They stay on the menu marked "sold out"; never remove them.
- How are allergens listed? With the 14 EU allergen names, in lower case, separated by commas.
- How are customer email addresses stored? Lower-cased and trimmed.

## Shop operations

- What format do menu item codes use? Three capital letters, for example LAT or CAP.
- Where do opening hours live? In src/hours.js, as 24-hour "HH:MM" strings for each weekday.
- What happens to seasonal drinks after their season? Hide them after their end date; never delete them.
- How is the menu sorted? By category, then by price, cheapest first.
- What do gift card codes look like? 12 digits in groups of four separated by spaces.
- How are phone numbers stored? In E.164 format, for example +447700900123.
- Which units do recipes use? Grams and millilitres, never ounces.
- What are the cup sizes called? small, regular and large; never medium.
- Which milks do we offer, and in what order are they listed? whole, semi-skimmed, oat, soy, almond, in that order.
- When do weekly reports run? On Mondays, covering the previous Monday to Sunday.
