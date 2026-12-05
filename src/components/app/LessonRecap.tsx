import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api, API_BASE, formatWhen } from "@/lib/api";

export function LessonRecap({ classId, classroomId, canManage }: {
  classId: string;
  classroomId: string;
  canManage: boolean;
}) {
  const { data: classroom, isError: classroomError } = useQuery({
    queryKey: ["lesson-recap-resources", classroomId],
    queryFn: () => api.classroom(classroomId),
  });
  const { data: assignments, isError: assignmentsError } = useQuery({
    queryKey: ["lesson-recap-assignments", classroomId],
    queryFn: () => api.assignments(classroomId),
  });
  const { data: attendance, isError: attendanceError } = useQuery({
    queryKey: ["lesson-recap-attendance", classId],
    queryFn: () => api.sessionAttendance(classId),
    enabled: canManage,
  });

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-2xl border bg-card p-5">
        <Link to="/classrooms/$id" params={{ id: classroomId }} search={{ section: "resources" }} className="font-semibold text-primary hover:underline">
          Classroom resources
        </Link>
        {classroomError && <p className="text-sm text-destructive">Resources could not be loaded.</p>}
        {classroom && (classroom.resources.length ? (
          <ul className="space-y-2 text-sm">
            {classroom.resources.map((resource) => (
              <li key={resource.id}>
                <a
                  href={resource.url ?? `${API_BASE}/classrooms/${classroomId}/resources/${resource.id}/file`}
                  className="underline underline-offset-4 wrap-anywhere"
                  target="_blank"
                  rel="noreferrer"
                >
                  {resource.title}
                </a>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No resources have been shared.</p>)}
      </section>
      <section className="space-y-3 rounded-2xl border bg-card p-5">
        <Link to="/classrooms/$id" params={{ id: classroomId }} search={{ section: "assignments" }} className="font-semibold text-primary hover:underline">
          Classroom assignments
        </Link>
        {assignmentsError && <p className="text-sm text-destructive">Assignments could not be loaded.</p>}
        {assignments && (assignments.items.length ? (
          <ul className="space-y-2 text-sm">
            {assignments.items.map((assignment) => (
              <li key={assignment.id} className="space-y-1">
                <p className="wrap-anywhere font-medium">{assignment.title}</p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  {assignment.due_at && <span className="text-muted-foreground">Due {formatWhen(assignment.due_at)}</span>}
                  {assignments.manages ? (
                    <Link to="/classrooms/$id" params={{ id: classroomId }} search={{ section: "assignments" }} className="text-primary underline">
                      {assignment.pending} to grade
                    </Link>
                  ) : assignment.submission?.score != null && (
                    <span className="text-muted-foreground">Grade {assignment.submission.score}/{assignment.points}</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No assignments have been published.</p>)}
      </section>
      {canManage && (
        <section className="space-y-3 rounded-2xl border bg-card p-5">
          <div className="flex flex-wrap justify-between gap-2">
            <h2 className="font-semibold">Session attendance</h2>
            <div className="flex flex-wrap gap-3">
              <Link to="/classrooms/$id" params={{ id: classroomId }} search={{ section: "attendance" }} className="text-sm text-primary underline">
                Edit attendance
              </Link>
              <a href={`${API_BASE}/classes/${classId}/attendance.csv`} className="text-sm text-primary underline">Download CSV</a>
            </div>
          </div>
          {attendanceError && <p className="text-sm text-destructive">Attendance could not be loaded.</p>}
          {attendance && (
            <ul className="divide-y text-sm">
              {attendance.rows.map((row) => (
                <li key={row.id} className="flex flex-wrap justify-between gap-1 py-2">
                  <span className="min-w-0 wrap-anywhere">{row.name}</span>
                  <span className="text-muted-foreground">
                    {row.present === null ? "Unavailable" : row.present ? "Present" : "Absent"}
                    {row.override !== null && " · Manual"} · {row.minutes} min
                  </span>
                </li>
              ))}
              {!attendance.rows.length && <li className="text-muted-foreground">No attendance records.</li>}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
