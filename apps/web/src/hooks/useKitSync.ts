import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addCloudKitItem,
  fetchCloudKit,
  fetchMe,
  mergeCloudKit,
  removeCloudKitItem,
  swapCloudKitItem,
  type AuthUser,
  type CloudKit,
} from '../lib/api';
import type { CatalogItem } from '../lib/install-actions';

export const KIT_STORAGE_KEY = 'skilltome-my-kit';

function emitKitCount(count: number) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('skilltome-kit-updated', { detail: { count } }));
  }
}

export interface UseKitSyncOptions {
  items: CatalogItem[];
  catalogLoaded: boolean;
  indexFailed: boolean;
  onNotify: (message: string, sub?: string, uri?: string) => void;
  onRecordKitAdd?: (id: string) => void;
}

export function useKitSync({
  items,
  catalogLoaded,
  indexFailed,
  onNotify,
  onRecordKitAdd,
}: UseKitSyncOptions) {
  const [kitIds, setKitIds] = useState<string[]>([]);
  const [sharedPreviewIds, setSharedPreviewIds] = useState<string[]>([]);
  const [lastBulkAdded, setLastBulkAdded] = useState<string[] | null>(null);
  const [authResolved, setAuthResolved] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [cloudKit, setCloudKit] = useState<CloudKit | null>(null);
  const [swappingId, setSwappingId] = useState<string | null>(null);

  const catalogItemsRef = useRef<CatalogItem[]>(items);
  const catalogLoadedRef = useRef<boolean>(catalogLoaded);
  const indexFailedRef = useRef<boolean>(indexFailed);
  const kitIdsRef = useRef<string[]>([]);
  const authUserRef = useRef<AuthUser | null>(null);
  const syncGenRef = useRef(0);
  const toggleSeqRef = useRef(0);
  const bulkUndoTimerRef = useRef<number | null>(null);
  const pendingMergeUserRef = useRef<AuthUser | null>(null);
  const pendingGuestIdsRef = useRef<string[]>([]);

  catalogItemsRef.current = items;
  catalogLoadedRef.current = catalogLoaded;
  indexFailedRef.current = indexFailed;
  kitIdsRef.current = kitIds;
  authUserRef.current = authUser;

  useEffect(() => {
    emitKitCount(kitIds.length);
  }, [kitIds.length]);

  useEffect(() => {
    const hashMatch = window.location.hash.match(/kit=([a-z0-9,-]+)/i);
    if (hashMatch) {
      const fromUrl = Array.from(
        new Set(
          hashMatch[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );
      if (fromUrl.length > 0) {
        setSharedPreviewIds(fromUrl);
      }
    }

    try {
      const raw = localStorage.getItem(KIT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const loaded = parsed.filter((id) => typeof id === 'string');
          setKitIds(loaded);
          kitIdsRef.current = loaded;
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!catalogLoaded) return;
    const validIds = new Set(items.map((i) => i.id));
    setKitIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
    setSharedPreviewIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [items, catalogLoaded]);

  useEffect(() => {
    if (!authResolved || (!catalogLoaded && !indexFailed) || authUser) return;
    try {
      if (kitIds.length === 0) {
        localStorage.removeItem(KIT_STORAGE_KEY);
      } else {
        localStorage.setItem(KIT_STORAGE_KEY, JSON.stringify(kitIds));
      }
    } catch {}
  }, [kitIds, authUser, authResolved, catalogLoaded, indexFailed]);

  useEffect(() => {
    let cancelled = false;

    async function syncUserKit(nextUser: AuthUser | null, isExplicitEvent = false) {
      const gen = ++syncGenRef.current;
      const previousUser = authUserRef.current;
      setAuthUser(nextUser);
      authUserRef.current = nextUser;

      if (!nextUser) {
        pendingMergeUserRef.current = null;
        pendingGuestIdsRef.current = [];
        setCloudKit(null);
        if (isExplicitEvent && previousUser) {
          setKitIds([]);
          kitIdsRef.current = [];
          try {
            localStorage.removeItem(KIT_STORAGE_KEY);
          } catch {}
        }
        return;
      }

      if (!catalogLoadedRef.current && !indexFailedRef.current) {
        pendingMergeUserRef.current = nextUser;
        pendingGuestIdsRef.current = previousUser ? [] : [...kitIdsRef.current];
        try {
          const remote = await fetchCloudKit();
          if (cancelled || gen !== syncGenRef.current) return;
          setCloudKit(remote);
          setKitIds(remote.abilityIds);
          kitIdsRef.current = remote.abilityIds;
        } catch {
          // Wait for catalog load before retrying merge
        }
        return;
      }

      pendingMergeUserRef.current = null;
      pendingGuestIdsRef.current = [];
      const validIds = new Set(catalogItemsRef.current.map((i) => i.id));
      try {
        const guestIds = previousUser
          ? []
          : kitIdsRef.current.filter((id) => !catalogLoadedRef.current || validIds.has(id));
        const remote = await fetchCloudKit();
        if (cancelled || gen !== syncGenRef.current) return;
        const missingLocal = guestIds.filter((id) => !remote.abilityIds.includes(id));
        const synced =
          missingLocal.length > 0 ? (await mergeCloudKit(missingLocal)).kit : remote;
        if (cancelled || gen !== syncGenRef.current) return;
        setCloudKit(synced);
        setKitIds(synced.abilityIds);
        kitIdsRef.current = synced.abilityIds;
        try {
          localStorage.removeItem(KIT_STORAGE_KEY);
        } catch {}
      } catch {
        // Keep local state if session lookup fails
      }
    }

    fetchMe().then((me) => {
      if (!cancelled) {
        setAuthResolved(true);
        if (syncGenRef.current === 0) syncUserKit(me.user, false);
      }
    });

    const onAuthChanged = (e: Event) => {
      setAuthResolved(true);
      const nextUser = ((e as CustomEvent).detail?.user as AuthUser | null) ?? null;
      syncUserKit(nextUser, true);
    };
    window.addEventListener('skilltome-auth-changed', onAuthChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('skilltome-auth-changed', onAuthChanged);
    };
  }, []);

  useEffect(() => {
    const user = pendingMergeUserRef.current;
    if (!user || (!catalogLoaded && !indexFailed)) return;
    pendingMergeUserRef.current = null;
    const captured = pendingGuestIdsRef.current;
    pendingGuestIdsRef.current = [];
    const validIds = new Set(catalogItemsRef.current.map((i) => i.id));
    const guestIds = captured.filter((id) => !catalogLoaded || validIds.has(id));
    if (guestIds.length === 0) return;
    mergeCloudKit(guestIds)
      .then(({ kit }) => {
        if (authUserRef.current?.id !== user.id) return;
        setCloudKit(kit);
        setKitIds(kit.abilityIds);
        kitIdsRef.current = kit.abilityIds;
        try {
          localStorage.removeItem(KIT_STORAGE_KEY);
        } catch {}
      })
      .catch(() => {});
  }, [catalogLoaded, indexFailed]);

  useEffect(() => {
    return () => {
      if (bulkUndoTimerRef.current !== null) {
        window.clearTimeout(bulkUndoTimerRef.current);
      }
    };
  }, []);

  const toggleInKit = useCallback(
    (id: string) => {
      const activeUser = authUserRef.current;
      const activeSyncGen = syncGenRef.current;
      const seq = ++toggleSeqRef.current;
      const adding = !kitIdsRef.current.includes(id);
      if (adding) onRecordKitAdd?.(id);
      setKitIds((prev) =>
        adding ? Array.from(new Set([...prev, id])) : prev.filter((x) => x !== id)
      );

      if (activeUser) {
        const op = adding ? addCloudKitItem(id) : removeCloudKitItem(id);
        op.then((updated) => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          if (seq !== toggleSeqRef.current) return;
          setCloudKit(updated);
          setKitIds(updated.abilityIds);
          kitIdsRef.current = updated.abilityIds;
          onNotify(
            adding ? 'Saved to Cloud Kit' : 'Removed from Cloud Kit',
            adding ? 'Available in connected Skilltome MCP apps' : undefined
          );
        }).catch(() => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          setKitIds((prev) =>
            adding ? prev.filter((x) => x !== id) : Array.from(new Set([...prev, id]))
          );
          onNotify('Could not sync Kit');
        });
      } else if (adding) {
        onNotify('Saved on this device', 'Sign in on Account to sync across MCP apps');
      } else {
        onNotify('Removed from My Kit');
      }
    },
    [onNotify, onRecordKitAdd]
  );

  const swapKitItem = useCallback(
    async (oldId: string, newId: string) => {
      const activeUser = authUserRef.current;
      const activeSyncGen = syncGenRef.current;
      const seq = ++toggleSeqRef.current;
      setSwappingId(oldId);
      try {
        const updated = await swapCloudKitItem(oldId, newId);
        if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser?.id) return;
        if (seq !== toggleSeqRef.current) return;
        setCloudKit(updated);
        setKitIds(updated.abilityIds);
        kitIdsRef.current = updated.abilityIds;
        onNotify(`Swapped to ${newId}`);
      } catch {
        if (activeUser && syncGenRef.current === activeSyncGen) {
          fetchCloudKit()
            .then((remote) => {
              if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
              setCloudKit(remote);
              setKitIds(remote.abilityIds);
              kitIdsRef.current = remote.abilityIds;
            })
            .catch(() => {});
        }
        onNotify('Could not swap Kit item');
      } finally {
        setSwappingId(null);
      }
    },
    [onNotify]
  );

  const mergeSharedPreview = useCallback(() => {
    const prev = kitIdsRef.current;
    const activeUser = authUserRef.current;
    const activeSyncGen = syncGenRef.current;
    const seq = ++toggleSeqRef.current;
    const toMerge = sharedPreviewIds.filter((id) => !prev.includes(id));
    const next = Array.from(new Set([...prev, ...sharedPreviewIds]));
    setKitIds(next);
    kitIdsRef.current = next;
    if (activeUser && toMerge.length > 0) {
      mergeCloudKit(toMerge)
        .then(({ kit }) => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          if (seq !== toggleSeqRef.current) return;
          setCloudKit(kit);
          setKitIds(kit.abilityIds);
          kitIdsRef.current = kit.abilityIds;
        })
        .catch(() => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          setKitIds(prev);
          kitIdsRef.current = prev;
          onNotify('Could not merge shared Kit');
        });
    }
    setSharedPreviewIds([]);
  }, [sharedPreviewIds, onNotify]);

  const bulkAddIds = useCallback(
    (toAdd: string[]) => {
      const prev = [...kitIdsRef.current];
      const activeUser = authUserRef.current;
      const activeSyncGen = syncGenRef.current;
      const seq = ++toggleSeqRef.current;
      const next = Array.from(new Set([...prev, ...toAdd]));

      setKitIds(next);
      kitIdsRef.current = next;
      setLastBulkAdded(toAdd);
      if (bulkUndoTimerRef.current !== null) {
        window.clearTimeout(bulkUndoTimerRef.current);
      }
      bulkUndoTimerRef.current = window.setTimeout(() => {
        setLastBulkAdded(null);
        bulkUndoTimerRef.current = null;
      }, 8000);

      if (activeUser) {
        mergeCloudKit(toAdd)
          .then(({ kit }) => {
            if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
            if (seq !== toggleSeqRef.current) return;
            setCloudKit(kit);
            setKitIds(kit.abilityIds);
            kitIdsRef.current = kit.abilityIds;
          })
          .catch(() => {
            if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
            setKitIds(prev);
            kitIdsRef.current = prev;
            setLastBulkAdded(null);
            onNotify('Could not sync Kit');
          });
      }
    },
    [onNotify]
  );

  const undoBulkAdd = useCallback(() => {
    if (!lastBulkAdded || lastBulkAdded.length === 0) return;
    const toRemove = [...lastBulkAdded];
    const removeSet = new Set(toRemove);
    const activeUser = authUserRef.current;
    const activeSyncGen = syncGenRef.current;
    const seq = ++toggleSeqRef.current;

    if (bulkUndoTimerRef.current !== null) {
      window.clearTimeout(bulkUndoTimerRef.current);
      bulkUndoTimerRef.current = null;
    }
    setLastBulkAdded(null);
    setKitIds((prev) => {
      const updated = prev.filter((id) => !removeSet.has(id));
      kitIdsRef.current = updated;
      return updated;
    });

    if (activeUser) {
      Promise.allSettled(toRemove.map((id) => removeCloudKitItem(id)))
        .then(() => fetchCloudKit())
        .then((remote) => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          if (seq !== toggleSeqRef.current) return;
          setCloudKit(remote);
          setKitIds(remote.abilityIds);
          kitIdsRef.current = remote.abilityIds;
        })
        .catch(() => {
          if (syncGenRef.current !== activeSyncGen || authUserRef.current?.id !== activeUser.id) return;
          onNotify('Could not sync undo');
        });
    }
  }, [lastBulkAdded, onNotify]);

  return {
    kitIds,
    sharedPreviewIds,
    setSharedPreviewIds,
    lastBulkAdded,
    authUser,
    cloudKit,
    swappingId,
    toggleInKit,
    swapKitItem,
    mergeSharedPreview,
    bulkAddIds,
    undoBulkAdd,
  };
}
