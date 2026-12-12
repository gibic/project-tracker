import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_tasks_pull_requests_state" AS ENUM('open', 'merged', 'closed');
  CREATE TABLE "tasks_pull_requests" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"repo" varchar NOT NULL,
  	"number" numeric NOT NULL,
  	"state" "enum_tasks_pull_requests_state" DEFAULT 'open' NOT NULL,
  	"title" varchar NOT NULL,
  	"url" varchar NOT NULL
  );
  
  ALTER TABLE "tasks_pull_requests" ADD CONSTRAINT "tasks_pull_requests_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "tasks_pull_requests_order_idx" ON "tasks_pull_requests" USING btree ("_order");
  CREATE INDEX "tasks_pull_requests_parent_id_idx" ON "tasks_pull_requests" USING btree ("_parent_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "tasks_pull_requests" CASCADE;
  DROP TYPE "public"."enum_tasks_pull_requests_state";`)
}
