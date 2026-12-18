"use client";
import { useEffect } from "react";
import type { Game } from "@/draw/Game";
import { aiTitle, renameRoom } from "@/draw/http";
import { freeAi, listAiKeys } from "@/lib/aiKeys";
import { errorMessage } from "@/lib/errors";
import type { NoticeAction, Tone } from "./Toast";

const CHECK_MS = 5000;
const WORDY_ENOUGH = 3;
// boards this tab has had named, or tried to: once each, however often the canvas remounts
const tried = new Set<string>();

/**
 * Names a board that started without a name, from what's on it, once its
 * owner has an AI key and three shapes carry words. Undo puts the stand-in
 * back, which, like any rename, ends auto-title. A failure leaves the
 * stand-in, quietly.
 */
export function useAutoTitle(
  game: Game | undefined,
  roomId: string,
  enabled: boolean,
  onRename: (name: string) => void,
  notify: (message: string, tone: Tone, action?: NoticeAction) => void
) {
  useEffect(() => {
    if (!game || !enabled || tried.has(roomId)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const undo = async (previous: string) => {
      try {
        await renameRoom(roomId, previous);
        onRename(previous);
      } catch (err) {
        notify(`Couldn't put back “${previous}” - ${errorMessage(err, "rename it from the dashboard")}`, "error");
      }
    };
    const check = async () => {
      if (stopped) return;
      if (game.wordyShapes() < WORDY_ENOUGH) {
        timer = setTimeout(check, CHECK_MS);
        return;
      }
      tried.add(roomId);
      try {
        const { slug, previous } = await aiTitle(roomId, game.boardDigest(null));
        onRename(slug);
        notify(`Named this board “${slug}”`, "success", { label: "Undo", run: () => void undo(previous) });
      } catch {
        // named since (409), no usable name (422), or anything else: the stand-in stays
      }
    };

    listAiKeys()
      // no key of your own: free AI names it, if you have a use left today (naming doesn't take one)
      .then(async (keys) => keys.length > 0 || (await freeAi().then((f) => f.on && !f.guest && f.left > 0)))
      .then((can) => {
        if (can) void check();
      })
      .catch(() => {});
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [game, roomId, enabled, onRename, notify]);
}
