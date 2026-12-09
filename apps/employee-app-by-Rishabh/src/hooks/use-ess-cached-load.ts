import { useCallback, useRef, type MutableRefObject } from "react";
import { useFocusEffect } from "expo-router";
import {
  type EssWarmScope,
  markEssScopeWarm,
  shouldSkipEssRefetch,
} from "@/lib/ess-snapshot-cache";

type SnapshotWithSavedAt = { savedAt: string };

type UseEssCachedLoadOptions<TSnapshot extends SnapshotWithSavedAt> = {
  scope: EssWarmScope;
  employeeId: string | null | undefined;
  detail?: string | null;
  /** Paint cached rows before deciding whether to network. */
  readSnapshot: (employeeId: string) => Promise<TSnapshot | null>;
  applySnapshot: (snap: TSnapshot) => void;
  /** Network fetch + persist. Caller should write snapshot + return savedAt-bearing data optional. */
  loadNetwork: () => Promise<void>;
  onError?: (err: unknown) => void;
  /** When true, always network (pull-to-refresh / after mutation already invalidated warm). */
  forceRefetchRef?: MutableRefObject<boolean>;
};

/**
 * Cache-first focus loader: paint snapshot → skip network if session-warm + TTL fresh.
 * Mutations should call invalidateEssScopeWarm / invalidateEssScopes before remount focus.
 */
export function useEssCachedLoad<TSnapshot extends SnapshotWithSavedAt>(
  options: UseEssCachedLoadOptions<TSnapshot>,
) {
  const {
    scope,
    employeeId,
    detail,
    readSnapshot,
    applySnapshot,
    loadNetwork,
    onError,
    forceRefetchRef,
  } = options;

  const applyRef = useRef(applySnapshot);
  applyRef.current = applySnapshot;
  const loadRef = useRef(loadNetwork);
  loadRef.current = loadNetwork;
  const readRef = useRef(readSnapshot);
  readRef.current = readSnapshot;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void (async () => {
        const id = employeeId;
        let savedAt: string | undefined;
        if (id) {
          try {
            const snap = await readRef.current(id);
            if (!cancelled && snap) {
              applyRef.current(snap);
              savedAt = snap.savedAt;
            }
          } catch {
            /* ignore bad cache */
          }
        }

        const force = forceRefetchRef?.current === true;
        if (force && forceRefetchRef) forceRefetchRef.current = false;

        if (
          !force &&
          id &&
          shouldSkipEssRefetch(scope, id, savedAt, detail)
        ) {
          return;
        }

        try {
          if (!cancelled) await loadRef.current();
          if (!cancelled && id) markEssScopeWarm(scope, id, detail);
        } catch (err) {
          if (!cancelled) onErrorRef.current?.(err);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [detail, employeeId, forceRefetchRef, scope]),
  );
}
