/** What a message typed into the AI chat can ask for. */
export const CHOICES = ["draw", "ask", "tidy"] as const;
export type Choice = (typeof CHOICES)[number];

/** The model's one word, read: the one choice it names, or ask when it names none or several, as an answer changes nothing on the board. */
export function pickOf(said: string, canTidy: boolean): Choice {
  const named = CHOICES.filter((c) => (c !== "tidy" || canTidy) && new RegExp(`\\b${c}\\b`, "i").test(said));
  return named.length === 1 ? named[0]! : "ask";
}
