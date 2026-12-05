import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type School } from "@/lib/api";
import { useSession } from "@/lib/session";

const SchoolWorkspaceContext = createContext<{
  schools: School[];
  activeSchool: School | undefined;
  loading: boolean;
  error: Error | null;
  selectSchool: (id: string) => void;
} | null>(null);

export function SchoolWorkspaceProvider({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const accountId = user && user.role !== "admin" ? user.id : undefined;
  const storageKey = accountId ? `klaslane.${user?.role}-school.${accountId}` : undefined;
  const [selection, setSelection] = useState<{ accountId: string; schoolId: string | undefined }>();
  const schools = useQuery({
    queryKey: ["schools", accountId],
    queryFn: api.schools,
    enabled: Boolean(accountId),
    refetchInterval: 15_000,
  });

  useEffect(() => {
    if (!accountId || !storageKey) return;
    let schoolId: string | undefined;
    try {
      schoolId = localStorage.getItem(storageKey) ?? undefined;
    } catch {
      // The switcher still works for this visit when browser storage is unavailable.
    }
    setSelection({ accountId, schoolId });
  }, [accountId, storageKey]);

  const options = accountId ? schools.data ?? [] : [];
  const initialized = Boolean(accountId && selection?.accountId === accountId);
  const activeSchool = initialized
    ? options.find((school) => school.id === selection?.schoolId) ?? options[0]
    : undefined;

  const selectSchool = useCallback((id: string) => {
    if (!accountId || !storageKey || !options.some((school) => school.id === id)) return;
    setSelection({ accountId, schoolId: id });
    try {
      localStorage.setItem(storageKey, id);
    } catch {
      // The selected school remains active in memory.
    }
  }, [options, accountId, storageKey]);

  return (
    <SchoolWorkspaceContext.Provider
      value={{
        schools: options,
        activeSchool,
        loading: Boolean(accountId && (!initialized || schools.isPending)),
        error: accountId ? schools.error : null,
        selectSchool,
      }}
    >
      {children}
    </SchoolWorkspaceContext.Provider>
  );
}

export function useSchoolWorkspace() {
  const context = useContext(SchoolWorkspaceContext);
  if (!context) throw new Error("Missing school workspace provider");
  return context;
}

export function useSchoolWorkspaceForContent(schoolId: string | null | undefined) {
  const { selectSchool } = useSchoolWorkspace();
  useEffect(() => {
    if (schoolId) selectSchool(schoolId);
  }, [schoolId, selectSchool]);
}
