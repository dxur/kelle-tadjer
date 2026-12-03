# Customers

A **customer** is a phone number (`orders.phone_normalized`). The same person ordering twice under two
spellings of their number (`0555…`, `+213 555…`) is still one customer, because the phone is normalized
when the order is saved (see `normalizePhone` in `app/lib/utils.ts`).

Nothing about a customer is stored as a separate profile. Every figure is computed from the orders:

| Figure | Meaning |
|---|---|
| Orders | every order with that phone |
| Open | orders in `new`, `confirmed` or `shipped` |
| Delivered / returned / cancelled | counts by `orders.status` |
| Delivery rate | delivered ÷ (delivered + returned); blank until one of the two happens |
| Spent | total of **delivered** orders (minor units) |
| Name, wilaya | taken from the latest order |

The only data written about a customer is in the `customers` table: a free-text **note** and a
**blocked** flag, keyed by phone. A phone has a row only once someone saved a note or flag on it.

## Where it shows up

- **Admin → Customers** (`/admin/customers`): the list, 50 per page. Search by name, or by phone
  (three or more digits; `0555…`, `213555…` and a partial number all match). Tabs: all, repeat (2+
  orders), returned (1+ return), blocked. Sort by last order, most orders or most spent.
- **Admin → Customers → one phone** (`/admin/customers/<phone>`): totals, the note and blocked switch,
  every order (newest first, up to 200), and a **New order** button.
- **Order screen**: a one-line summary of the customer's history, the note and a red *Blocked* badge.

## Blocked

Blocking is a warning for agents, not a hard stop: it marks the phone as one to be careful with (fake
orders, refused parcels). It does not prevent new orders or change any status. Use the note for the
reason.

## Permissions

Everything in this section requires `orders.view_all`, the same permission that lets a staff member
see every order. Without it the server refuses the request. Saving a note or the blocked
flag is also gated by `orders.view_all`; the server checks it, not just the hidden button.

## Code

- `app/lib/server/customers.server.ts`: list, detail, save and the order-screen summary. The list is
  one `GROUP BY orders.phone_normalized` query plus a `COUNT` for the same filters.
- `app/routes/admin/customers.tsx`, `app/routes/admin/customer.tsx`: the two screens.
- `app/components/admin/customer-summary.tsx`: the order-screen line.
