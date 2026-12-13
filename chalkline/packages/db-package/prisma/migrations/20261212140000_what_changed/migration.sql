-- AlterTable
ALTER TABLE "Shape" ADD COLUMN     "editedAt" TIMESTAMP(3),
ADD COLUMN     "editedById" TEXT;

-- CreateTable
CREATE TABLE "BoardVisit" (
    "roomId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoardVisit_pkey" PRIMARY KEY ("roomId","userId")
);

-- CreateIndex
CREATE INDEX "BoardVisit_userId_idx" ON "BoardVisit"("userId");

-- CreateIndex
CREATE INDEX "Shape_roomId_editedAt_idx" ON "Shape"("roomId", "editedAt");

-- AddForeignKey
ALTER TABLE "Shape" ADD CONSTRAINT "Shape_editedById_fkey" FOREIGN KEY ("editedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardVisit" ADD CONSTRAINT "BoardVisit_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardVisit" ADD CONSTRAINT "BoardVisit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

