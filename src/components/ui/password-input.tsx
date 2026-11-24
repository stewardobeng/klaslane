import { useState, type ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type PasswordInputProps = Omit<ComponentProps<typeof Input>, "type" | "value"> & { value?: string };

export function PasswordInput({ value, onChange, className, ...props }: PasswordInputProps) {
  const [revealed, setRevealed] = useState(false);
  const [hasInput, setHasInput] = useState(false);
  const hasPassword = value === undefined ? hasInput : Boolean(value);
  const label = revealed ? "Hide password" : "Show password";
  const Icon = revealed ? EyeOff : Eye;

  return (
    <div className="relative">
      <Input
        {...props}
        type={revealed && hasPassword ? "text" : "password"}
        value={value}
        className={cn("pr-11 [&::-ms-reveal]:hidden", className)}
        onChange={(event) => {
          setHasInput(Boolean(event.target.value));
          if (!event.target.value) setRevealed(false);
          onChange?.(event);
        }}
      />
      {hasPassword && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="absolute top-1 right-1 size-8 text-foreground"
          aria-label={label}
          title={label}
          disabled={props.disabled}
          onClick={() => setRevealed((current) => !current)}
        >
          <Icon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
