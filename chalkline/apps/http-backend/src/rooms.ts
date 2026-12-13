import { prismaClient } from "@repo/db-package/client";

// autoTitle and searchPrint are for search; the dashboard's list doesn't send them
const room = { id: true, slug: true, shareId: true, createdAt: true, autoTitle: true, searchPrint: true } as const;

/**
 * Every board someone can open: the ones they made and the ones they've
 * joined, each newest first. The dashboard's list and search both read this,
 * so search can't reach a board the dashboard wouldn't show.
 */
export async function visibleRooms(userId: string) {
  // independent queries, run together
  const [owned, memberships] = await Promise.all([
    prismaClient.room.findMany({ where: { adminId: userId }, orderBy: { createdAt: "desc" }, select: room }),
    prismaClient.roomMember.findMany({
      where: { userId },
      orderBy: { joinedAt: "desc" },
      select: { joinedAt: true, room: { select: { ...room, admin: { select: { id: true, username: true, photo: true } } } } },
    }),
  ]);
  return { owned, joined: memberships.map(({ joinedAt, room }) => ({ ...room, joinedAt })) };
}
