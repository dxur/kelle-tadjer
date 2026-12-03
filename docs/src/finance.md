# Finance & profitability

All money is integer minor units; days are `YYYY-MM-DD` in the store timezone. Viewing needs
`finance.view`, writing `finance.manage`.

## Profit & loss (`/admin/finance`)

For a range: revenue (totals of orders delivered in it) − cost of goods (`cost_total`) − courier fees
(`COALESCE(courier_fee, shipping_price)` on delivered, `return_fee` on returned) = gross profit;
− ad spend (`ad_spend.amount`, all products and general) − expenses = net profit.
The `marketing_other` expense category is for non-ad marketing (printing, samples); ads belong in Marketing.

## Position (all time)

- `capitalNet` = injections − withdrawals (`capital_movements`, managed in Expenses > Capital).
- `cashEstimate` = capitalNet + courier settlements − supplier payments − expenses − ad spend.
- `receivables` = cash on delivery with the courier (shipped orders) + delivered-not-paid-out.
- `equityEstimate` = cashEstimate + inventory value + receivables − payables.
- `returnOnCapital` = all-time net profit ÷ capitalNet (null when capitalNet <= 0).

Limits: only money recorded in the app is counted. Bank balances, unrecorded purchases or
withdrawals make the real figures differ.

## Product profitability (`/admin/profitability`)

Cohort = orders **created** in the range, set against ad spend **dated** in the same range. Per product
(via `order_items`; multi-product orders allocate by share = line total ÷ order subtotal):

- leads = distinct orders containing it; confirmed = stage confirmed/shipped/delivered/returned;
  confirmRate = confirmed ÷ leads; deliveryRate = delivered ÷ (delivered + returned).
- revenue = share × total, cogs = unit_cost × quantity, deliveryFees = share × courier fee (delivered);
  returnFees = share × return_fee (returned); adSpend = ad_spend rows with that product.
- netProfit = revenue − cogs − deliveryFees − returnFees − adSpend. Ad spend without a product is shown
  as "unattributed" and reduces the total.

## Break-even

With c = (revenue − cogs − deliveryFees) ÷ delivered and r = returnFees ÷ returned:

- profit per lead before ads = confirmRate × (deliveryRate × c − (1 − deliveryRate) × r) = break-even CPL
- break-even CPA = c − (1 − deliveryRate) ÷ deliveryRate × r
- actual CPL = adSpend ÷ leads, actual CPA = adSpend ÷ delivered, ROAS = revenue ÷ adSpend

The calculator on the same page applies these formulas to typed-in values, solves the break-even selling
price for a given CPL, and divides fixed monthly costs (prefilled from the last 90 days of expenses) by
profit per lead to get leads needed per month.
