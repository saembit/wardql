export const ACME = "acme";
export const GLOBEX = "globex";

// Fixed dates keep the transcript identical on every run
const day = (date: string): Date => new Date(`${date}T00:00:00Z`);

export const CUSTOMER_ROWS = [
  { id: "c_ada", tenantId: ACME, name: "Ada Lovelace", tier: "enterprise" },
  { id: "c_grace", tenantId: ACME, name: "Grace Hopper", tier: "pro" },
  { id: "c_linus", tenantId: ACME, name: "Linus Torvalds", tier: "free" },
  { id: "c_margaret", tenantId: ACME, name: "Margaret Hamilton", tier: "free" },
  { id: "c_hank", tenantId: GLOBEX, name: "Hank Scorpio", tier: "enterprise" },
  { id: "c_homer", tenantId: GLOBEX, name: "Homer Simpson", tier: "free" },
];

export const ORDER_ROWS = [
  { id: "o_1001", tenantId: ACME, customerId: "c_ada", status: "open", total: 120.5, createdAt: day("2026-03-01") },
  { id: "o_1002", tenantId: ACME, customerId: "c_grace", status: "paid", total: 80, createdAt: day("2026-03-02") },
  { id: "o_1003", tenantId: ACME, customerId: "c_linus", status: "open", total: 42, createdAt: day("2026-03-03") },
  { id: "o_1004", tenantId: ACME, customerId: "c_ada", status: "shipped", total: 310, createdAt: day("2026-03-04") },
  { id: "o_2001", tenantId: GLOBEX, customerId: "c_hank", status: "open", total: 9999, createdAt: day("2026-03-01") },
  { id: "o_2002", tenantId: GLOBEX, customerId: "c_homer", status: "paid", total: 150, createdAt: day("2026-03-02") },
  { id: "o_2003", tenantId: GLOBEX, customerId: "c_homer", status: "open", total: 75.25, createdAt: day("2026-03-05") },
];

export const EMPLOYEE_ROWS = [
  { id: "e_alice", tenantId: ACME, name: "Alice Park", department: "support", salary: 68000 },
  { id: "e_tom", tenantId: ACME, name: "Tom Reyes", department: "engineering", salary: 142000 },
  { id: "e_rita", tenantId: ACME, name: "Rita Okafor", department: "finance", salary: 97000 },
  { id: "e_bob", tenantId: GLOBEX, name: "Bob Stone", department: "support", salary: 71500 },
  { id: "e_wendy", tenantId: GLOBEX, name: "Wendy Zhao", department: "engineering", salary: 151000 },
];

export const PAYROLL_RUN_ROWS = [
  { id: "pr_a1", tenantId: ACME, period: "2026-02", totalPaid: 307000 },
  { id: "pr_g1", tenantId: GLOBEX, period: "2026-02", totalPaid: 222500 },
];
