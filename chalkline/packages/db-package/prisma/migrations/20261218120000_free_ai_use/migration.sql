-- CreateTable
CREATE TABLE "FreeAiUse" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FreeAiUse_pkey" PRIMARY KEY ("userId","day")
);

-- AddForeignKey
ALTER TABLE "FreeAiUse" ADD CONSTRAINT "FreeAiUse_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
