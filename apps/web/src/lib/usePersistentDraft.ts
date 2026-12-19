import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import { clearDraft, readDraft, sameDraft, savedDraft, writeDraft } from "./drafts";

export function usePersistentDraft<T>(key: string, serverValue: T | undefined, fallback: T) {
  const [restored, setRestored] = useState(() => readDraft<T>(key) !== undefined);
  const [value, updateValue] = useState<T>(() => readDraft<T>(key) ?? fallback);
  const [base, setBase] = useState<T | undefined>(undefined);
  const [storageError, setStorageError] = useState<string | null>(null);
  const current = useRef(value);
  const baseRef = useRef(base);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const dirty = base !== undefined && !sameDraft(value, base);
  const encodedServer = JSON.stringify(serverValue);
  useEffect(() => {
    if (serverValue === undefined) return;
    if ((baseRef.current === undefined && readDraft(key) === undefined) || sameDraft(current.current, baseRef.current)) {
      current.current = serverValue; updateValue(serverValue);
    }
    baseRef.current = serverValue; setBase(serverValue);
  }, [encodedServer]);
  const setValue = useCallback((action: SetStateAction<T>) => {
    const next = typeof action === "function" ? (action as (previous: T) => T)(current.current) : action;
    current.current = next; updateValue(next);
    setStorageError(writeDraft(key, next));
  }, [key]);
  const saved = (snapshot: T, normalized: T = snapshot) => {
    if (!mounted.current) {
      if (sameDraft(readDraft(key), snapshot)) clearDraft(key);
      return;
    }
    baseRef.current = normalized; setBase(normalized);
    if (!savedDraft(current.current, snapshot, normalized).dirty) {
      current.current = normalized; updateValue(normalized); clearDraft(key); setRestored(false); setStorageError(null);
    } else setStorageError(writeDraft(key, current.current));
  };
  const discard = () => {
    if (baseRef.current !== undefined) { current.current = baseRef.current; updateValue(baseRef.current); clearDraft(key); setRestored(false); }
  };
  useEffect(() => {
    const listener = (event: BeforeUnloadEvent) => { if (dirty && storageError) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", listener);
    return () => window.removeEventListener("beforeunload", listener);
  }, [dirty, storageError]);
  return { value, setValue, dirty, restored, storageError, saved, discard };
}
