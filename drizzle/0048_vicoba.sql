CREATE TABLE "vikundi_loans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"loan_no" text NOT NULL,
	"cycle_no" integer NOT NULL,
	"principal" numeric(18, 2) NOT NULL,
	"interest_pct" numeric(18, 2) NOT NULL,
	"months" integer NOT NULL,
	"interest" numeric(18, 2) NOT NULL,
	"total_due" numeric(18, 2) NOT NULL,
	"paid" numeric(18, 2) DEFAULT '0' NOT NULL,
	"reason" text NOT NULL,
	"payout_phone" text NOT NULL,
	"status" text DEFAULT 'PENDING_APPROVAL' NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"disbursed_at" timestamp with time zone,
	"disbursed_ref" text,
	"disbursed_method" text,
	"disbursed_by_user_id" uuid,
	"due_date" timestamp with time zone,
	"repaid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vikundi_loans_loanNo_unique" UNIQUE("loan_no")
);
--> statement-breakpoint
CREATE TABLE "vikundi_shareouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"cycle_no" integer NOT NULL,
	"status" text DEFAULT 'PENDING_APPROVAL' NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requested_by_member_id" uuid NOT NULL,
	"total_shares" integer,
	"fund" numeric(18, 2),
	"savings" numeric(18, 2),
	"profit" numeric(18, 2),
	"lines" jsonb,
	"approved_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "share_price" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "max_shares_week" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "social_fund_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "loan_multiplier" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "loan_interest_pct" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "loan_max_months" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "cycle_no" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "cycle_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vikundi_payments" ADD COLUMN "shares" integer;--> statement-breakpoint
ALTER TABLE "vikundi_payments" ADD COLUMN "loan_id" uuid;--> statement-breakpoint
ALTER TABLE "vikundi_payments" ADD COLUMN "cycle_no" integer;--> statement-breakpoint
ALTER TABLE "vikundi_loans" ADD CONSTRAINT "vikundi_loans_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_loans" ADD CONSTRAINT "vikundi_loans_member_id_vikundi_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."vikundi_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_shareouts" ADD CONSTRAINT "vikundi_shareouts_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vikundi_loans_group_id_status_index" ON "vikundi_loans" USING btree ("group_id","status");--> statement-breakpoint
CREATE INDEX "vikundi_loans_member_id_index" ON "vikundi_loans" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "vikundi_shareouts_group_id_status_index" ON "vikundi_shareouts" USING btree ("group_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "vikundi_shareouts_group_id_cycle_no_index" ON "vikundi_shareouts" USING btree ("group_id","cycle_no") WHERE status in ('PENDING_APPROVAL', 'APPROVED', 'PAID');--> statement-breakpoint
-- Aina mbili tu za vikundi: vikundi vilivyopo (familia, msiba, marafiki, n.k.) vinakuwa Friends & Family. Data nyingine haiguswi.
UPDATE "vikundi_groups" SET "type" = 'FRIENDS_FAMILY' WHERE "type" NOT IN ('FRIENDS_FAMILY', 'VICOBA');
