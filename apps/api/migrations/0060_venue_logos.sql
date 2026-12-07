CREATE TABLE "venue_logos" (
	"venue_id" text PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"bytes" "bytea",
	"content_type" text,
	"sha256" text,
	"width" integer,
	"height" integer,
	"byte_size" integer,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "venue_logos_public_id" CHECK ("venue_logos"."public_id" ~ '^[A-Za-z0-9_-]{22}$'),
	CONSTRAINT "venue_logos_version" CHECK ("venue_logos"."version" >= 1),
	CONSTRAINT "venue_logos_image" CHECK (num_nulls("venue_logos"."bytes", "venue_logos"."content_type", "venue_logos"."sha256", "venue_logos"."width", "venue_logos"."height", "venue_logos"."byte_size") IN (0, 6)),
	CONSTRAINT "venue_logos_content_type" CHECK ("venue_logos"."content_type" IN ('image/png', 'image/jpeg')),
	CONSTRAINT "venue_logos_sha256" CHECK ("venue_logos"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "venue_logos_pixels" CHECK ("venue_logos"."width" BETWEEN 64 AND 1024 AND "venue_logos"."height" BETWEEN 64 AND 1024),
	CONSTRAINT "venue_logos_byte_size" CHECK ("venue_logos"."byte_size" BETWEEN 1 AND 204800 AND "venue_logos"."byte_size" = octet_length("venue_logos"."bytes"))
);
--> statement-breakpoint
ALTER TABLE "venue_logos" ADD CONSTRAINT "venue_logos_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_venue_logos_public_id" ON "venue_logos" USING btree ("public_id");