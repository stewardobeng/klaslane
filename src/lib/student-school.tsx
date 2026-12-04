import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type School } from "@/lib/api";
import { useSession } from "@/lib/session";

const StudentSchoolContext = createContext<{
  schools: School[];
  activeSchool: School | undefined;
  loading: boolean;
  error: Error | null;
  selectSchool: (id: string) => void;
} | null>(null);

export function StudentSchoolProvider({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const studentId = user?.role === "student" ? user.id : undefined;
  const [selection, setSelection] = useState<{ studentId: string; schoolId: string | undefined }>();
  const schools = useQuery({
    queryKey: ["schools", studentId],
    queryFn: api.schools,
    enabled: Boolean(studentId),
    refetchInterval: 15_000,
  });

  useEffect(() => {
    if (!studentId) return;
    let schoolId: string | undefined;
    try {
      schoolId = localStorage.getItem(`klaslane.student-school.${studentId}`) ?? undefined;
    } catch {
      // The switcher still works for this visit when browser storage is unavailable.
    }
    setSelection({ studentId, schoolId });
  }, [studentId]);

  const options = studentId ? schools.data ?? [] : [];
  const initialized = Boolean(studentId && selection?.studentId === studentId);
  const activeSchool = initialized
    ? options.find((school) => school.id === selection?.schoolId) ?? options[0]
    : undefined;

  const selectSchool = useCallback((id: string) => {
    if (!studentId || !options.some((school) => school.id === id)) return;
    setSelection({ studentId, schoolId: id });
    try {
      localStorage.setItem(`klaslane.student-school.${studentId}`, id);
    } catch {
      // The selected school remains active in memory.
    }
  }, [options, studentId]);

  return (
    <StudentSchoolContext.Provider
      value={{
        schools: options,
        activeSchool,
        loading: Boolean(studentId && (!initialized || schools.isPending)),
        error: studentId ? schools.error : null,
        selectSchool,
      }}
    >
      {children}
    </StudentSchoolContext.Provider>
  );
}

export function useStudentSchool() {
  const context = useContext(StudentSchoolContext);
  if (!context) throw new Error("Missing student school provider");
  return context;
}

export function useStudentSchoolForContent(schoolId: string | null | undefined) {
  const { selectSchool } = useStudentSchool();
  useEffect(() => {
    if (schoolId) selectSchool(schoolId);
  }, [schoolId, selectSchool]);
}
