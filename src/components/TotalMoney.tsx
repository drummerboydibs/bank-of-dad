import { formatCents } from "../lib/money";

/**
 * The big "Total money" card on a kid's home page. It turns red when the
 * total is below $0. The card changes color rather than the text, because red
 * text on the green card would be too low-contrast to read; white on red-700
 * keeps about 6.5:1. The minus sign says "negative" without relying on color.
 */
export function TotalMoney({ cents }: { cents: number }) {
  const negative = cents < 0;
  return (
    <div
      className={`card text-center text-white ${
        negative ? "border-red-700 bg-red-700" : "border-green-700 bg-green-700"
      }`}
    >
      <p className={`text-sm ${negative ? "text-red-100" : "text-green-100"}`}>Total money</p>
      <p className="text-3xl font-bold text-white">{formatCents(cents)}</p>
    </div>
  );
}
