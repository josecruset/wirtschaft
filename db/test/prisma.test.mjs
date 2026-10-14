import { test } from "node:test";
import assert from "node:assert/strict";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "@prisma/client";
import { withDatabase, users, runtimeRole } from "./helpers.mjs";
test("Prisma maps all 18 migrated domain tables/columns and enforces owner RLS inside transactions", async () => {
  await withDatabase(async (context) => {
    const { client, schema, url } = context;
    assert.equal(Prisma.dmmf.datamodel.models.length, 18);
    for (const model of Prisma.dmmf.datamodel.models) {
      const columns = (
        await client.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY column_name",
          [schema, model.dbName ?? model.name],
        )
      ).rows.map((row) => row.column_name);
      assert.deepEqual(
        model.fields
          .filter((field) => field.kind !== "object")
          .map((field) => field.dbName ?? field.name)
          .sort(),
        columns,
        model.name,
      );
    }
    const { first, second } = await users(client);
    const role = await runtimeRole(context);
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url }, { schema }),
    });
    const actor = (owner, run) =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('role', ${role}, true)`;
        if (owner)
          await tx.$queryRaw`SELECT set_config('wirtschaft.user_id', ${owner}, true)`;
        return run(tx);
      });
    try {
      const observations = await actor(null, (tx) =>
        tx.observation.findMany({
          where: { series_id: "00000000-0000-4000-8000-000000000101" },
        }),
      );
      assert.equal(observations[0].value.toString(), "100");
      assert.equal(observations[0].source_published_at, null);
      const dashboard = await actor(first, (tx) =>
        tx.dashboard.create({
          data: { owner_user_id: first, title: "ORM fixture" },
        }),
      );
      await actor(first, (tx) =>
        tx.dashboard_chart.create({
          data: {
            dashboard_id: dashboard.id,
            owner_user_id: first,
            chart_type: "line",
          },
        }),
      );
      const own = await actor(first, (tx) =>
        tx.dashboard.findUnique({
          where: { id: dashboard.id },
          include: { dashboard_chart: true },
        }),
      );
      assert.equal(own.dashboard_chart.length, 1);
      assert.equal(
        await actor(second, (tx) =>
          tx.dashboard.findUnique({ where: { id: dashboard.id } }),
        ),
        null,
      );
      assert.equal(
        await actor(null, (tx) =>
          tx.dashboard.findUnique({ where: { id: dashboard.id } }),
        ),
        null,
      );
      await assert.rejects(
        actor(second, (tx) =>
          tx.dashboard.create({
            data: { owner_user_id: first, title: "Forged owner" },
          }),
        ),
      );
      assert.equal(
        (
          await actor(second, (tx) =>
            tx.dashboard.deleteMany({ where: { id: dashboard.id } }),
          )
        ).count,
        0,
      );
      assert.equal(
        (
          await actor(first, (tx) =>
            tx.dashboard.deleteMany({ where: { id: dashboard.id } }),
          )
        ).count,
        1,
      );
    } finally {
      await prisma.$disconnect();
    }
  });
});
