ALTER TABLE "membership_audit" DROP CONSTRAINT "membership_audit_action";--> statement-breakpoint
ALTER TABLE "venues" ALTER COLUMN "notifications_enabled" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "venues" ALTER COLUMN "notifications_enabled" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "email_confirmed_by" text;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "email_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "email_confirmed_digest" text;--> statement-breakpoint
ALTER TABLE "venues" ADD COLUMN "email_confirmed_template" text;--> statement-breakpoint
ALTER TABLE "membership_audit" ADD CONSTRAINT "membership_audit_action" CHECK ("membership_audit"."action" IN ('invited', 'invite_revoked', 'redeemed', 'member_removed', 'role_changed', 'creator_transferred', 'guest_blocked', 'guest_unblocked', 'retention_changed', 'email_identity_confirmed'));--> statement-breakpoint
UPDATE "venues" SET "notifications_enabled" = NULL WHERE "notifications_enabled" = false;