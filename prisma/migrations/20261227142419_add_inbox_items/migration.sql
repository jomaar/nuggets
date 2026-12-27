-- CreateTable
CREATE TABLE "inbox_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ready',
    "title" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "sourceNuggetId" TEXT,
    "model" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "inbox_items_status_idx" ON "inbox_items"("status");

-- CreateIndex
CREATE INDEX "inbox_items_kind_idx" ON "inbox_items"("kind");
