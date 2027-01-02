/** Public receipt. Times are UTC ISO strings. No host routing fields. */
export type AlarmReceipt = {
  id: string;
  requestId: string;
  note: string | null;
  minRemainingPercent: number | null;
  quotaDeferrals: number;
  dueAt: string;
  nextCheck: string | null;
  status: "pending" | "dispatching" | "fired" | "cancelled" | "review";
  reason: string | null;
  turnId: string | null;
};
