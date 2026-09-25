-- AlterTable
ALTER TABLE "nuggets" ADD COLUMN "analyzedAt" DATETIME;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_nugget_concepts" (
    "nuggetId" TEXT NOT NULL,
    "conceptId" TEXT NOT NULL,
    "relevance" REAL NOT NULL DEFAULT 1.0,
    "note" TEXT,
    "source" TEXT NOT NULL DEFAULT 'ai',

    PRIMARY KEY ("nuggetId", "conceptId"),
    CONSTRAINT "nugget_concepts_nuggetId_fkey" FOREIGN KEY ("nuggetId") REFERENCES "nuggets" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "nugget_concepts_conceptId_fkey" FOREIGN KEY ("conceptId") REFERENCES "concepts" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_nugget_concepts" ("conceptId", "note", "nuggetId", "relevance") SELECT "conceptId", "note", "nuggetId", "relevance" FROM "nugget_concepts";
DROP TABLE "nugget_concepts";
ALTER TABLE "new_nugget_concepts" RENAME TO "nugget_concepts";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- Backfill: until now every nugget was analysed at creation. Those that got
-- concept edges count as analysed then; edgeless ones (failed/empty extraction)
-- stay NULL and show "noch nicht analysiert" in the single view.
UPDATE "nuggets" SET "analyzedAt" = "createdAt"
WHERE "id" IN (SELECT DISTINCT "nuggetId" FROM "nugget_concepts");
