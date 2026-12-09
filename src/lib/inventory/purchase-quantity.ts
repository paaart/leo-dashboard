// Keep these bounds aligned with inventory_purchases.quantity (numeric(14,3)).
export const PURCHASE_QUANTITY_STEP = 0.001;
export const PURCHASE_QUANTITY_MAX = 99_999_999_999.999;

export function parsePurchaseQuantity(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;

  // Check decimal digits before converting so values like 1.001 aren't
  // rejected by binary floating-point multiplication.
  const decimal = String(value).trim();
  if (!/^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(decimal)) return undefined;

  const quantity = Number(decimal);
  return quantity >= PURCHASE_QUANTITY_STEP && quantity <= PURCHASE_QUANTITY_MAX
    ? quantity
    : undefined;
}
