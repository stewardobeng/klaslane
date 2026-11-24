import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function AuthenticatorCode({
  id,
  recovery = true,
  label,
}: {
  id: string;
  recovery?: boolean;
  label?: string;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {label ?? (recovery ? "Authenticator or recovery code" : "Authenticator code")}
      </Label>
      <Input
        id={id}
        name="code"
        autoComplete="one-time-code"
        autoCapitalize="off"
        spellCheck={false}
        inputMode={recovery ? "text" : "numeric"}
        pattern={recovery ? undefined : "[0-9]{6}"}
        maxLength={recovery ? 48 : 6}
        required
      />
    </div>
  );
}
