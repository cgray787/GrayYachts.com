/**
 * Builds the server-trusted `parsed.price_goal` record for a /sell valuation
 * lead from the raw POST body. Never trusts the client's own `price_goal_kind`
 * / `price_goal_amount` beyond range-checking them — a tampered typed amount
 * or an answer that doesn't match a known band falls back to "drop", not to
 * a guess, so a bad client payload never silently mislabels the lead.
 */

export type PriceGoalKind = "band" | "typed" | "not_sure";

export type PriceGoalParsed = {
  price_goal: { answer: string; kind: PriceGoalKind; amount: number | null; asked_at: string };
} | null;

/**
 * Selectable price bands. "Not sure yet" is handled separately.
 * The first six are the live /sell quiz. The rest are the /sell-preview quiz.
 * Both are accepted so a preview lead stores kind "band" the same way a live
 * lead does. Length is not an enum — any string the quiz sends is kept as-is.
 */
export const PRICE_BANDS: readonly string[] = [
  "Under $100,000",
  "$100,000 – $250,000",
  "$250,000 – $500,000",
  "$500,000 – $1 million",
  "$1 million – $2.5 million",
  "$2.5 million and up",
  "Under $25,000",
  "$25,000 – $50,000",
  "$50,000 – $100,000",
  "$100,000 – $200,000",
  "$200,000 and up",
];

export function buildPriceGoal(body: Record<string, unknown>): PriceGoalParsed {
  let answer = String(body.price_goal ?? "").slice(0, 200).trim();
  if (!answer) return null;

  const typedAmount = Number(body.price_goal_amount);
  const validTyped =
    body.price_goal_kind === "typed" &&
    Number.isInteger(typedAmount) &&
    typedAmount >= 1000 &&
    typedAmount <= 1_000_000_000;

  let kind: PriceGoalKind | null = null;
  let amount: number | null = null;

  if (answer === "Not sure yet") {
    kind = "not_sure";
  } else if (validTyped) {
    kind = "typed";
    amount = typedAmount;
    // Store the server's own formatting, never the client's free text.
    answer = "$" + typedAmount.toLocaleString("en-US");
  } else if (PRICE_BANDS.includes(answer)) {
    kind = "band";
  }

  if (!kind) return null;

  const submittedAt = body.submitted_at;
  const asked_at =
    typeof submittedAt === "string" && !Number.isNaN(Date.parse(submittedAt))
      ? submittedAt
      : new Date().toISOString();

  return { price_goal: { answer, kind, amount, asked_at } };
}
