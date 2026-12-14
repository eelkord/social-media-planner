import { describe, expect, it } from "vitest";
import type { Brand, Workspace } from "../src/domain.js";
import { canAddBrand, PLANS, writableBrandIds } from "../src/plans.js";

const ws = (tier: Workspace["tier"], graceUntil?: Date): Workspace => ({ id: "ws", name: "w", tier, createdAt: new Date(), graceUntil });
const brands = (n: number): Brand[] =>
  Array.from({ length: n }, (_, i) => ({ id: `b${i}`, workspaceId: "ws", name: `B${i}`, createdAt: new Date(2026, 0, i + 1) }));

describe("plans", () => {
  it("prices and brand limits match the pricing", () => {
    expect(PLANS.free).toMatchObject({ priceCents: 0, maxBrands: 1 });
    expect(PLANS.pro).toMatchObject({ priceCents: 1000, maxBrands: 5 });
    expect(PLANS.company).toMatchObject({ priceCents: 3000, maxBrands: null });
  });

  it("enforces brand limits per tier", () => {
    expect(canAddBrand(ws("free"), 0)).toBe(true);
    expect(canAddBrand(ws("free"), 1)).toBe(false);
    expect(canAddBrand(ws("pro"), 4)).toBe(true);
    expect(canAddBrand(ws("pro"), 5)).toBe(false);
    expect(canAddBrand(ws("company"), 500)).toBe(true);
  });

  it("keeps the oldest brands writable after a downgrade", () => {
    const list = brands(3).reverse();
    expect([...writableBrandIds(ws("free"), list)]).toEqual(["b0"]);
    expect(writableBrandIds(ws("pro"), list).size).toBe(3);
  });

  it("keeps every brand writable during the grace period", () => {
    const now = new Date();
    const grace = new Date(now.getTime() + 86_400_000);
    expect(writableBrandIds(ws("free", grace), brands(4), now).size).toBe(4);
    expect(writableBrandIds(ws("free", new Date(now.getTime() - 1)), brands(4), now).size).toBe(1);
  });
});
