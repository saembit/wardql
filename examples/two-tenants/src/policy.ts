import type { PolicyInput } from "@wardql/core";

// Counts under this size are suppressed so a count can't single out one customer
const MIN_CUSTOMER_GROUP_SIZE = 3;
const MAX_ORDER_LIMIT = 50;

// The one filter every rule shares, rows of the caller's own tenant only
const OWN_TENANT = { field: "tenantId", op: "eq", value: { $principal: "claims.tenantId" } } as const;

const hasRole = (role: string) => ({ field: "claims.roles", op: "contains", value: role }) as const;

export const policy: PolicyInput = {
  rules: [
    {
      id: "orders-support",
      entity: "orders",
      actions: ["find", "count"],
      when: hasRole("support"),
      rowFilter: OWN_TENANT,
      maxLimit: MAX_ORDER_LIMIT,
    },
    {
      // Support looks customers up by name, which the customer.name join on orders needs. Only id and
      // name are readable row by row, a find over any other field would give an exact count by listing rows
      id: "customers-support-lookup",
      entity: "customers",
      actions: ["find"],
      when: hasRole("support"),
      rowFilter: OWN_TENANT,
      fields: { allow: ["id", "name"] },
    },
    {
      // The threshold guards counting by the fields support can't read row by row, such as tier. It
      // protects nothing for a field the lookup rule above can also find on
      id: "customers-support",
      entity: "customers",
      actions: ["count"],
      when: hasRole("support"),
      rowFilter: OWN_TENANT,
      minGroupSize: MIN_CUSTOMER_GROUP_SIZE,
    },
    {
      id: "employees-hr",
      entity: "employees",
      actions: ["find", "count"],
      when: hasRole("hr"),
      rowFilter: OWN_TENANT,
    },
    {
      // Support can look people up, but salary can't be selected, filtered, or sorted on
      id: "employees-support",
      entity: "employees",
      actions: ["find"],
      when: hasRole("support"),
      rowFilter: OWN_TENANT,
      fields: { deny: ["salary"] },
    },
    {
      // No support rule exists for payroll, so support staff fall through to deny
      id: "payroll-finance",
      entity: "payrollRuns",
      actions: ["find", "count"],
      when: hasRole("finance"),
      rowFilter: OWN_TENANT,
    },
  ],
};
