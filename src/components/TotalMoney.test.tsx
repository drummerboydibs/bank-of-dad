import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { TotalMoney } from "./TotalMoney";

describe("TotalMoney", () => {
  it("is green with the total in white", () => {
    const { container } = render(<TotalMoney cents={1250} />);
    expect(screen.getByText("$12.50")).toHaveClass("text-white");
    expect(container.firstChild).toHaveClass("bg-green-700");
  });

  it("stays green at exactly $0", () => {
    const { container } = render(<TotalMoney cents={0} />);
    expect(container.firstChild).toHaveClass("bg-green-700");
  });

  it("turns red below $0, keeping the minus sign as a non-color cue", () => {
    const { container } = render(<TotalMoney cents={-700} />);
    expect(container.firstChild).toHaveClass("bg-red-700");
    expect(container.firstChild).not.toHaveClass("bg-green-700");
    expect(screen.getByText("-$7.00")).toHaveClass("text-white");
  });
});
