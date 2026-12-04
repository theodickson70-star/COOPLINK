CREATE TABLE "vikundi_fines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"period" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"reason" text,
	"status" text DEFAULT 'UNPAID' NOT NULL,
	"imposed_by_member_id" uuid NOT NULL,
	"paid_payment_id" uuid,
	"paid_at" timestamp with time zone,
	"waived_by_member_id" uuid,
	"waived_at" timestamp with time zone,
	"waive_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "fine_due_day" integer;--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "fine_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "fine_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vikundi_groups" ADD COLUMN "fine_set_by_member_id" uuid;--> statement-breakpoint
ALTER TABLE "vikundi_payments" ADD COLUMN "fine_id" uuid;--> statement-breakpoint
ALTER TABLE "vikundi_fines" ADD CONSTRAINT "vikundi_fines_group_id_vikundi_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."vikundi_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vikundi_fines" ADD CONSTRAINT "vikundi_fines_member_id_vikundi_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."vikundi_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vikundi_fines_member_id_period_index" ON "vikundi_fines" USING btree ("member_id","period");--> statement-breakpoint
CREATE INDEX "vikundi_fines_group_id_status_index" ON "vikundi_fines" USING btree ("group_id","status");