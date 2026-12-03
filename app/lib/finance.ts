/** Finance constants shared by the server and the admin UI (no secrets here). */
export const EXPENSE_CATEGORIES = ["rent", "salaries", "packaging", "utilities", "transport", "equipment", "fees", "marketing_other", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const isExpenseCategory = (v: unknown): v is ExpenseCategory => typeof v === "string" && (EXPENSE_CATEGORIES as readonly string[]).includes(v);
