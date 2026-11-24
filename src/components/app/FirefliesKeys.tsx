import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";

const keysQuery = ["fireflies-keys"];

export function FirefliesKeys() {
  const cache = useQueryClient();
  const [label, setLabel] = useState("");
  const [key, setKey] = useState("");
  const { data, isError } = useQuery({ queryKey: keysQuery, queryFn: api.firefliesKeys });
  const mutation = useMutation({
    mutationFn: async (action: () => Promise<unknown>) => action(),
    onSuccess: () => cache.invalidateQueries({ queryKey: keysQuery }),
  });

  function add(event: FormEvent) {
    event.preventDefault();
    mutation.mutate(async () => {
      await api.addFirefliesKey(label, key);
      setLabel("");
      setKey("");
    });
  }

  return (
    <section className="space-y-3 rounded-2xl border bg-card p-4">
      <h2 className="font-bold">Fireflies transcription</h2>
      <form className="flex flex-wrap items-end gap-2" onSubmit={add}>
        <label className="text-sm font-medium">
          Key label
          <Input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            required
            maxLength={100}
          />
        </label>
        <label className="text-sm font-medium">
          Fireflies API key
          <Input
            type="password"
            autoComplete="off"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            required
            minLength={8}
            maxLength={512}
          />
        </label>
        <Button type="submit" disabled={mutation.isPending}>
          Add key
        </Button>
      </form>
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load Fireflies keys.
        </p>
      )}
      {mutation.error && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error.message}
        </p>
      )}
      {data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No Fireflies keys configured.</p>
      )}
      <ul className="space-y-2">
        {data?.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm"
          >
            <span className="mr-auto">
              {row.label} ·{" "}
              {row.enabled
                ? Date.parse(row.available_at) > Date.now()
                  ? "Cooling down"
                  : "Enabled"
                : "Disabled"}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(() => api.setFirefliesKey(row.id, !row.enabled))}
            >
              {row.enabled ? "Disable" : "Enable"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={mutation.isPending}
              onClick={() => {
                if (window.confirm(`Remove the Fireflies key “${row.label}”?`))
                  mutation.mutate(() => api.deleteFirefliesKey(row.id));
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
