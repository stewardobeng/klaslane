import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  backgroundPresets,
  readBackgroundImage,
  type CameraBackground,
} from "@/lib/camera-background";

export function CameraBackgroundField({
  value,
  disabled,
  inline = false,
  onChange,
}: {
  value: CameraBackground;
  disabled?: boolean;
  inline?: boolean;
  onChange: (value: CameraBackground) => Promise<void>;
}) {
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [upload, setUpload] = useState(false);
  const [error, setError] = useState("");
  const selected = value.startsWith("data:") ? "image" : value;

  async function update(next: () => CameraBackground | Promise<CameraBackground>) {
    setError("");
    setBusy(true);
    try {
      await onChange(await next());
      setUpload(false);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not change the camera background.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={
        inline ? "grid items-center gap-2 min-[385px]:grid-cols-[7rem_minmax(0,1fr)]" : "grid gap-2"
      }
      aria-busy={busy}
    >
      <Label htmlFor={id}>Camera background</Label>
      <div className={inline ? "flex min-w-0 items-center gap-2" : "grid gap-2"}>
        <select
          id={id}
          className="h-10 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-sm disabled:bg-muted disabled:text-muted-foreground"
          value={upload ? "image" : selected}
          disabled={disabled || busy}
          aria-describedby={error || busy ? `${id}-status` : undefined}
          onChange={(event) => {
            const choice = event.target.value;
            setUpload(choice === "image");
            setError("");
            if (choice === "image") fileInput.current?.click();
            else void update(() => choice as CameraBackground);
          }}
        >
          <option value="none">None</option>
          <option value="blur">Blur</option>
          {Object.entries(backgroundPresets).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
          <option value="image">Upload image</option>
        </select>
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-label="Upload a camera background image"
          hidden
          disabled={disabled || busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void update(() => readBackgroundImage(file));
          }}
        />
        {(upload || selected === "image") && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={inline ? "h-10 shrink-0" : "justify-self-start"}
            disabled={disabled || busy}
            onClick={() => fileInput.current?.click()}
          >
            {selected === "image" ? "Change image" : "Choose image"}
          </Button>
        )}
      </div>
      {(error || busy) && (
        <p
          id={`${id}-status`}
          role="status"
          className={`text-sm ${error ? "text-destructive" : "text-muted-foreground"} ${inline ? "min-[385px]:col-start-2" : ""}`}
        >
          {error || "Applying camera background…"}
        </p>
      )}
    </div>
  );
}
