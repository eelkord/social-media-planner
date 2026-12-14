import type { Brand, Tier, Workspace } from "./domain.js";

export interface Plan {
  tier: Tier;
  name: string;
  /** Monthly price in US cents. */
  priceCents: number;
  /** null = unlimited */
  maxBrands: number | null;
  maxSeats: number | null;
  maxScheduledPostsPerMonth: number | null;
  analyticsHistoryDays: number | null;
}

export const PLANS: Record<Tier, Plan> = {
  free: {
    tier: "free",
    name: "Free",
    priceCents: 0,
    maxBrands: 1,
    maxSeats: 1,
    maxScheduledPostsPerMonth: 30,
    analyticsHistoryDays: 30,
  },
  pro: {
    tier: "pro",
    name: "Pro",
    priceCents: 1000,
    maxBrands: 5,
    maxSeats: 3,
    maxScheduledPostsPerMonth: null,
    analyticsHistoryDays: 365,
  },
  company: {
    tier: "company",
    name: "Company",
    priceCents: 3000,
    maxBrands: null,
    maxSeats: null,
    maxScheduledPostsPerMonth: null,
    analyticsHistoryDays: null,
  },
};

export const GRACE_PERIOD_DAYS = 7;

export class PlanLimitError extends Error {
  constructor(
    message: string,
    readonly limit: keyof Plan,
    readonly tier: Tier,
  ) {
    super(message);
    this.name = "PlanLimitError";
  }
}

export function planFor(workspace: Pick<Workspace, "tier">): Plan {
  return PLANS[workspace.tier];
}

export function canAddBrand(workspace: Workspace, currentBrandCount: number): boolean {
  const max = planFor(workspace).maxBrands;
  return max === null || currentBrandCount < max;
}

export function inGrace(workspace: Workspace, now = new Date()): boolean {
  return !!workspace.graceUntil && workspace.graceUntil.getTime() > now.getTime();
}

/**
 * Brands beyond the plan limit (oldest kept first) become read-only once any grace period ends.
 * Read-only brands can still be viewed; posting and replying are paused. Nothing is deleted.
 */
export function writableBrandIds(workspace: Workspace, brands: Brand[], now = new Date()): Set<string> {
  const sorted = [...brands].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const max = planFor(workspace).maxBrands;
  if (max === null || inGrace(workspace, now)) return new Set(sorted.map((b) => b.id));
  return new Set(sorted.slice(0, max).map((b) => b.id));
}

export function canSchedulePost(workspace: Workspace, scheduledThisMonth: number): boolean {
  const max = planFor(workspace).maxScheduledPostsPerMonth;
  return max === null || scheduledThisMonth < max;
}
