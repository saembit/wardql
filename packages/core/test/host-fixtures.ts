import { createWard, type PipelineOptions, type Principal } from "../src";

export const ward = createWard({
  catalog: {
    entities: { docs: { fields: { id: { type: "string" }, tenantId: { type: "string", exposed: false } } } },
  },
  policy: {
    rules: [{
      id: "tenant-docs",
      entity: "docs",
      actions: ["find", "count"],
      rowFilter: { field: "tenantId", op: "eq", value: { $principal: "claims.tenantId" } },
    }],
  },
});

export const principal: Principal = { sub: "user", act: "agent", claims: { tenantId: "tenant-secret" } };
export const query = { op: "find", entity: "docs", fields: ["id"] };
export const pipelineOptions: PipelineOptions = {
  ward,
  principal,
  execute: async () => [null, { rows: [{ id: "doc", tenantId: "tenant-secret", secret: "private" }] }],
};
