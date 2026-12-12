import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_tasks_status" ADD VALUE 'review' BEFORE 'done';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "tasks" ALTER COLUMN "status" SET DATA TYPE text;
  ALTER TABLE "tasks" ALTER COLUMN "status" SET DEFAULT 'todo'::text;
  UPDATE "tasks" SET "status" = 'in_progress' WHERE "status" = 'review';
  DROP TYPE "public"."enum_tasks_status";
  CREATE TYPE "public"."enum_tasks_status" AS ENUM('todo', 'in_progress', 'done');
  ALTER TABLE "tasks" ALTER COLUMN "status" SET DEFAULT 'todo'::"public"."enum_tasks_status";
  ALTER TABLE "tasks" ALTER COLUMN "status" SET DATA TYPE "public"."enum_tasks_status" USING "status"::"public"."enum_tasks_status";`)
}
