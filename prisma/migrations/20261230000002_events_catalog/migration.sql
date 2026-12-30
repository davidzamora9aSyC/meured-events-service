ALTER TABLE "meured_events"."MeuredEvent"
  ALTER COLUMN "createdByAuthUserId" DROP NOT NULL,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "specialty" TEXT,
  ADD COLUMN "searchKey" TEXT,
  ADD COLUMN "organizer" TEXT,
  ADD COLUMN "officialUrl" TEXT,
  ADD COLUMN "modality" TEXT,
  ADD COLUMN "sourcePath" TEXT,
  ADD COLUMN "allDay" BOOLEAN NOT NULL DEFAULT false;

UPDATE "meured_events"."MeuredEvent"
SET "searchKey" = translate(lower("title" || ' ' || "description"), 'áéíóúñü', 'aeiounu');
