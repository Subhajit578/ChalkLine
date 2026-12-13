import axios from "axios";

/** A failed request made with fetch rather than axios (a stream), carrying the server's own words. */
export class RequestFailed extends Error {}

/** Server's message if it sent a string, else `fallback`. Never render a non-string: React throws on objects. */
export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof RequestFailed) return err.message || fallback;
  if (axios.isAxiosError(err)) {
    const message: unknown = err.response?.data?.message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return fallback;
}

/** The HTTP status of a failed request, or null when nothing answered. */
export function errorStatus(err: unknown): number | null {
  return axios.isAxiosError(err) ? err.response?.status ?? null : null;
}
