import type { CatalogInput } from "@wardql/core";

// Every tenant column is hidden, the model can't see it exists but policy can filter on it
const TENANT_FIELD = { type: "string", exposed: false } as const;

export const catalog: CatalogInput = {
  entities: {
    customers: {
      description: "Companies and people who buy from us",
      fields: {
        id: { type: "string" },
        tenantId: TENANT_FIELD,
        name: { type: "string" },
        tier: { type: "enum", values: ["free", "pro", "enterprise"] },
      },
    },
    orders: {
      description: "Customer orders",
      fields: {
        id: { type: "string" },
        tenantId: TENANT_FIELD,
        customerId: { type: "string" },
        status: { type: "enum", values: ["open", "paid", "shipped"] },
        total: { type: "number" },
        createdAt: { type: "datetime" },
      },
      relations: {
        customer: { kind: "one", entity: "customers", from: "customerId", to: "id" },
      },
    },
    employees: {
      description: "Staff directory",
      fields: {
        id: { type: "string" },
        tenantId: TENANT_FIELD,
        name: { type: "string" },
        department: { type: "string" },
        salary: { type: "integer" },
      },
    },
    payrollRuns: {
      description: "Monthly payroll totals",
      fields: {
        id: { type: "string" },
        tenantId: TENANT_FIELD,
        period: { type: "string" },
        totalPaid: { type: "integer" },
      },
    },
  },
};
