CREATE TABLE "vikundi_counters" (
	"key" text PRIMARY KEY NOT NULL,
	"value" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vikundi_expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"expense_no" text NOT NULL,
	"category" text NOT NULL,
	"beneficiary_member_id" uuid,
	"beneficiary_name" text NOT NULL,
	"payout_phone" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'PENDING_APPROVAL' NOT NULL,
	"requested_by_member_id" uuid NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"paid_ref" text,
	"paid_method" text,
	"paid_by_user_id" uuid,
	"paid_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vikundi_expenses_expenseNo_unique" UNIQUE("expense_no")
);
--> statement-breakpoint
CREATE TABLE "vikundi_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"description" text,
	"region" text,
	"district" text,
	"contribution_amount" numeric(18, 2),
	"contribution_frequency" text DEFAULT 'MONTHLY' NOT NULL,
	"approvals_required" integer DEFAULT 1 NOT NULL,
	"join_fee" numeric(18, 2) NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"status_reason" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vikundi_groups_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "vikundi_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"member_no" text NOT NULL,
	"role" text DEFAULT 'MWANACHAMA' NOT NULL,
	"status" text DEFAULT 'PENDING_FEE' NOT NULL,
	"joined_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"added_by_user_id" uuid,
	"added_by_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vikundi_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"provider" text NOT NULL,
	"phone" text NOT NULL,
	"payer_name" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request" jsonb NOT NULL,
	"teepay_id" text,
	"reference" text,
	"status" text DEFAULT 'SENDING' NOT NULL,
	"status_detail" text,
	"channel" text,
	"provider_fee" numeric(18, 2),
	"last_error" text,
	"last_synced_at" timestamp with time zone,
	"abandoned_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"receipt_no" text,
	"note" text,
	"created_by_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vikundi_payments_idempotencyKey_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "vikundi_payments_reference_unique" UNIQUE("reference"),
	CONSTRAINT "vikundi_payments_receiptNo_unique" UNIQUE("receipt_no")
);
--> statement-breakpoint
CREATE TABLE "vikundi_people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"name" text NOT NULL,
	"pin_hash" text NOT NULL,
	"pin_must_change" boolean DEFAULT true NOT NULL,
	"failed_pins" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"token_version" integer DEFAULT 0 NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vikundi_people_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
ALTER TABLE "vikundi_expenses" ADD CONSTRAINT "vikundi_expenses_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_expenses" ADD CONSTRAINT "vikundi_expenses_beneficiary_member_id_vikundi_members_id_fk" FOREIGN KEY ("beneficiary_member_id") REFERENCES "public"."vikundi_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_expenses" ADD CONSTRAINT "vikundi_expenses_requested_by_member_id_vikundi_members_id_fk" FOREIGN KEY ("requested_by_member_id") REFERENCES "public"."vikundi_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD CONSTRAINT "vikundi_groups_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_members" ADD CONSTRAINT "vikundi_members_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_members" ADD CONSTRAINT "vikundi_members_person_id_vikundi_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."vikundi_people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_payments" ADD CONSTRAINT "vikundi_payments_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_payments" ADD CONSTRAINT "vikundi_payments_member_id_vikundi_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."vikundi_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vikundi_expenses_group_id_status_index" ON "vikundi_expenses" USING btree ("group_id","status");--> statement-breakpoint
CREATE INDEX "vikundi_expenses_status_index" ON "vikundi_expenses" USING btree ("status");--> statement-breakpoint
CREATE INDEX "vikundi_groups_status_index" ON "vikundi_groups" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "vikundi_members_group_id_person_id_index" ON "vikundi_members" USING btree ("group_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vikundi_members_member_no_index" ON "vikundi_members" USING btree ("member_no");--> statement-breakpoint
CREATE INDEX "vikundi_members_group_id_index" ON "vikundi_members" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "vikundi_payments_group_id_status_index" ON "vikundi_payments" USING btree ("group_id","status");--> statement-breakpoint
CREATE INDEX "vikundi_payments_member_id_index" ON "vikundi_payments" USING btree ("member_id");