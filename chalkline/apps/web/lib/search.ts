import axios from "axios";
import { API_URL } from "./config";
import { getToken } from "./session";

/** the same cap as MAX_SEARCH_QUERY in @repo/common/types, which the server enforces */
export const MAX_SEARCH = 200;

/** One board a search found something in: its best match, and how many more places matched. */
export type SearchResult = {
  roomId: number;
  slug: string;
  shareId: string;
  owned: boolean;
  owner?: string;
  /** the words around the match, the searched words marked */
  snippet: { text: string; hit?: true }[];
  shapeIds: string[];
  by: "words" | "meaning" | "both";
  more: number;
};

export type SearchAnswer = {
  results: SearchResult[];
  /** off: no key that can search by meaning; failed: its provider couldn't, and `message` says why */
  meaning: { state: "on" | "off" | "failed"; message?: string };
  /** boards left out because they weren't read in time */
  unread: number;
};

export async function searchBoards(q: string, signal: AbortSignal): Promise<SearchAnswer> {
  return (await axios.post(`${API_URL}/search`, { q }, { headers: { Authorization: `Bearer ${getToken()}` }, signal })).data;
}
