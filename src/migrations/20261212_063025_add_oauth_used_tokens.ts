import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_oauth_used_tokens_kind" AS ENUM('code', 'refresh');
  CREATE TABLE "oauth_used_tokens" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"grant_id" integer NOT NULL,
  	"kind" "enum_oauth_used_tokens_kind" NOT NULL,
  	"token_hash" varchar NOT NULL,
  	"expires_at" timestamp(3) with time zone NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "oauth_used_tokens_id" integer;
  ALTER TABLE "oauth_used_tokens" ADD CONSTRAINT "oauth_used_tokens_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "oauth_used_tokens_grant_idx" ON "oauth_used_tokens" USING btree ("grant_id");
  CREATE UNIQUE INDEX "oauth_used_tokens_token_hash_idx" ON "oauth_used_tokens" USING btree ("token_hash");
  CREATE INDEX "oauth_used_tokens_updated_at_idx" ON "oauth_used_tokens" USING btree ("updated_at");
  CREATE INDEX "oauth_used_tokens_created_at_idx" ON "oauth_used_tokens" USING btree ("created_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_oauth_used_tokens_fk" FOREIGN KEY ("oauth_used_tokens_id") REFERENCES "public"."oauth_used_tokens"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_oauth_used_tokens_id_idx" ON "payload_locked_documents_rels" USING btree ("oauth_used_tokens_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "oauth_used_tokens" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "oauth_used_tokens" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_oauth_used_tokens_fk";
  
  DROP INDEX "payload_locked_documents_rels_oauth_used_tokens_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "oauth_used_tokens_id";
  DROP TYPE "public"."enum_oauth_used_tokens_kind";`)
}
