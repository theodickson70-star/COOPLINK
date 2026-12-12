CREATE TABLE "vikundi_payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"line_member_id" uuid,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"fee" numeric(18, 2),
	"total" numeric(18, 2),
	"fee_from" text DEFAULT 'COOPLINK' NOT NULL,
	"provider" text DEFAULT 'TEEPAY' NOT NULL,
	"quote_id" text,
	"idempotency_key" text NOT NULL,
	"reference" text,
	"status" text DEFAULT 'QUOTING' NOT NULL,
	"status_detail" text,
	"last_error" text,
	"trigger" text DEFAULT 'AUTO' NOT NULL,
	"user_id" uuid,
	"last_synced_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vikundi_payouts_idempotencyKey_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "vikundi_payouts" ADD CONSTRAINT "vikundi_payouts_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vikundi_payouts_status_index" ON "vikundi_payouts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "vikundi_payouts_purpose_ref_id_index" ON "vikundi_payouts" USING btree ("purpose","ref_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vikundi_payouts_one_live" ON "vikundi_payouts" USING btree ("purpose","ref_id",coalesce("line_member_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE status <> 'FAILED';