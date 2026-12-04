import type { Direction } from "../lib/transactions";

/**
 * The "+ Money in / – Money out" pair used by the add and edit forms.
 * Each option is a toggle button (aria-pressed) so assistive tech announces
 * which one is selected.
 */
export function DirectionToggle({
  value,
  onChange,
}: {
  value: Direction;
  onChange: (direction: Direction) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <button
        type="button"
        aria-pressed={value === "in"}
        onClick={() => onChange("in")}
        className={`btn ${value === "in" ? "btn-primary" : "btn-secondary"}`}
      >
        + Money in
      </button>
      <button
        type="button"
        aria-pressed={value === "out"}
        onClick={() => onChange("out")}
        className={`btn ${value === "out" ? "btn-danger" : "btn-secondary"}`}
      >
        – Money out
      </button>
    </div>
  );
}
