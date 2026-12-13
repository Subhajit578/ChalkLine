"use client";
import Link from "next/link";
import { foundLink } from "@/draw/found";
import type { SearchAnswer } from "@/lib/search";

const NOTHING = {
  all: "Nothing inside your boards matches",
  yours: "Nothing inside the boards you own matches",
  shared: "Nothing inside the boards shared with you matches",
};

/**
 * What a search inside boards found, above the board cards: a row a board,
 * each a link that opens the board at its best match. No `answer` yet means
 * the search is still running.
 */
export function BoardSearch({
  q,
  answer,
  filter,
  onAddKey,
}: {
  q: string;
  answer?: SearchAnswer;
  filter: keyof typeof NOTHING;
  onAddKey: () => void;
}) {
  const rows = (answer?.results ?? []).filter((row) => filter === "all" || row.owned === (filter === "yours"));
  return (
    <section className="pu-found" aria-labelledby="pu-found-title" aria-busy={!answer || undefined}>
      <div className="pu-found-head">
        <h2 id="pu-found-title">Inside your boards</h2>
        <p role="status">
          {!answer ? "Searching inside your boards…" : rows.length ? `${rows.length} found` : `${NOTHING[filter]} “${q}”.`}
        </p>
      </div>
      {rows.length > 0 && (
        <ul className="pu-found-list">
          {rows.map((row) => (
            <li key={row.roomId}>
              <Link href={foundLink(row.shareId, row.shapeIds)} className="pu-found-row">
                <span className="pu-found-name">{row.slug}</span>
                <span className="pu-found-tag">
                  {row.owned ? "Yours" : `by ${row.owner}`}
                  {/* only when no word matched, so a snippet with nothing marked makes sense */}
                  {row.by === "meaning" && " · by meaning"}
                </span>
                {/* board text is only ever text here, never markup */}
                <span className="pu-found-snippet">
                  {row.snippet.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : part.text))}
                </span>
                {row.more > 0 && (
                  <span className="pu-found-more">
                    +{row.more} more {row.more === 1 ? "place" : "places"}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {answer?.meaning.state === "off" && (
        <button type="button" className="pu-found-note" onClick={onAddKey}>
          Add an OpenAI or Gemini key to also search by meaning.
        </button>
      )}
      {answer?.meaning.state === "failed" && (
        <p className="pu-found-note">{(answer.meaning.message ?? "Search by meaning didn't work").replace(/\.$/, "")}. Showing word matches only.</p>
      )}
      {answer && answer.unread > 0 && <p className="pu-found-note">Some boards weren&apos;t read in time. Search again to include them.</p>}
    </section>
  );
}
