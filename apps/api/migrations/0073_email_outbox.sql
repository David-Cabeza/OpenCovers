CREATE TABLE "email_outbox" (
	"reservation_id" text NOT NULL,
	"recipient" text NOT NULL,
	"venue_id" text NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"first" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"mail_key" uuid NOT NULL,
	"in_doubt" boolean DEFAULT false NOT NULL,
	"claim" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "email_outbox_reservation_id_recipient_pk" PRIMARY KEY("reservation_id","recipient"),
	CONSTRAINT "email_outbox_recipient" CHECK ("email_outbox"."recipient" IN ('guest', 'venue')),
	CONSTRAINT "email_outbox_kind" CHECK (("email_outbox"."recipient" = 'guest' AND "email_outbox"."kind" IN ('confirmation', 'cancellation')) OR ("email_outbox"."recipient" = 'venue' AND "email_outbox"."kind" IN ('notice', 'cancellation_notice'))),
	CONSTRAINT "email_outbox_state" CHECK ("email_outbox"."state" IN ('pending', 'failed', 'uncertain')),
	CONSTRAINT "email_outbox_finished" CHECK (("email_outbox"."finished_at" IS NULL) = ("email_outbox"."state" = 'pending')),
	CONSTRAINT "email_outbox_expires" CHECK ("email_outbox"."expires_at" - "email_outbox"."created_at" <= interval '20 hours')
);
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_reservation_id_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."reservations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_email_outbox_due" ON "email_outbox" USING btree ("next_attempt_at") WHERE "email_outbox"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_email_outbox_finished" ON "email_outbox" USING btree ("finished_at") WHERE "email_outbox"."state" <> 'pending';