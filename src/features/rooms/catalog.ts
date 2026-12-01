import { useCallback, useEffect, useRef, useState } from "react";
import type { BoundedCache } from "../../core/cache";
import { type HttpClient, HttpProtocolError } from "../../transport/http";
import { type ConnectionState, connectionStateFor } from "../connection";

export type CatalogPhase =
  | { kind: "loading" }
  | { kind: "ready" }
  /** The bridge answered with an error envelope; the connection feature names the screen. */
  | { kind: "failed"; state: ConnectionState }
  /** No usable answer at all: the proxy is unreachable or the envelope was not the contract's. */
  | { kind: "unreachable"; reason: "network" | "protocol" }
  /** The catalog exceeds the client's 8 MiB policy and was refused rather than truncated. */
  | { kind: "over-capacity" };

/**
 * Load the catalog initially and allow quiet refreshes after successful sends.
 * Background failures leave the last authoritative desktop counts on screen.
 */
export function useCatalog(
  http: HttpClient,
  cache: BoundedCache,
): { phase: CatalogPhase; reload: () => void; refresh: () => void } {
  const [phase, setPhase] = useState<CatalogPhase>({ kind: "loading" });
  const current = useRef<AbortController | null>(null);
  const ready = useRef(false);
  const queued = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const start = useCallback(
    function load(quiet = false) {
      if (quiet && current.current) {
        queued.current = true;
        return;
      }
      if (quiet && !ready.current) return;
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      const live = () =>
        current.current === controller && !controller.signal.aborted;
      if (!quiet) setPhase({ kind: "loading" });
      void http.request({ path: "/rooms", signal: controller.signal }).then(
        (outcome) => {
          if (!live() || outcome.kind === "discarded") return;
          if (outcome.kind === "failure") {
            if (!quiet) {
              ready.current = false;
              setPhase({ kind: "failed", state: connectionStateFor(outcome) });
            }
            return;
          }
          if (cache.setCatalog(outcome.data.rooms)) {
            ready.current = true;
            if (!quiet) setPhase({ kind: "ready" });
          } else if (!quiet) {
            ready.current = false;
            setPhase({ kind: "over-capacity" });
          }
        },
        (error: unknown) => {
          if (!live() || quiet) return;
          ready.current = false;
          setPhase({
            kind: "unreachable",
            reason: error instanceof HttpProtocolError ? "protocol" : "network",
          });
        },
      ).finally(() => {
        if (!live()) return;
        current.current = null;
        if (queued.current) {
          queued.current = false;
          load(true);
        }
      });
    },
    [http, cache],
  );

  // Let the desktop commit its updated unread counter, and coalesce bursts
  // of local sends. A request in flight gets at most one trailing refresh.
  const refresh = useCallback(() => {
    if (timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      start(true);
    }, 500);
  }, [start]);

  const reload = useCallback(() => start(false), [start]);

  useEffect(() => {
    reload();
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      queued.current = false;
      ready.current = false;
      current.current?.abort();
      current.current = null;
    };
  }, [reload]);

  return { phase, reload, refresh };
}
