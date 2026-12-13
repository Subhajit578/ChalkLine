-- pgvector: Prisma writes the vector column below but not the extension it needs

CREATE EXTENSION IF NOT EXISTS vector;

-- AlterTable
ALTER TABLE "Room" ADD COLUMN     "searchPrint" TEXT;

-- CreateTable
CREATE TABLE "BoardChunk" (
    "id" SERIAL NOT NULL,
    "roomId" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "shapeIds" TEXT[],
    "text" TEXT NOT NULL,
    "folded" TEXT NOT NULL,

    CONSTRAINT "BoardChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChunkVector" (
    "chunkId" INTEGER NOT NULL,
    "model" TEXT NOT NULL,
    "embedding" vector(768) NOT NULL,

    CONSTRAINT "ChunkVector_pkey" PRIMARY KEY ("chunkId","model")
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardChunk_roomId_key_key" ON "BoardChunk"("roomId", "key");

-- AddForeignKey
ALTER TABLE "BoardChunk" ADD CONSTRAINT "BoardChunk_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChunkVector" ADD CONSTRAINT "ChunkVector_chunkId_fkey" FOREIGN KEY ("chunkId") REFERENCES "BoardChunk"("id") ON DELETE CASCADE ON UPDATE CASCADE;

