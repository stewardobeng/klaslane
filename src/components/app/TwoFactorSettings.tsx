import { useState, type FormEvent } from "react";
import { Copy, Download, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AuthenticatorCode } from "@/components/app/AuthenticatorCode";
import { StatusPill } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { api, type AuthenticatorSetup } from "@/lib/api";
import { updateSignedInProfile } from "@/lib/session";

type Step =
  | { kind: "identify" }
  | { kind: "scan"; setup: AuthenticatorSetup }
  | { kind: "disable" }
  | { kind: "whatsapp" }
  | { kind: "whatsapp-code"; phone: string }
  | { kind: "disable-whatsapp" }
  | { kind: "passkey" }
  | { kind: "disable-passkey" }
  | { kind: "replace" }
  | { kind: "codes"; codes: string[] };

const copy = {
  identify: {
    title: "Set up an authenticator",
    description: "Confirm your password before adding an authenticator app.",
    action: "Continue",
  },
  scan: {
    title: "Connect your authenticator",
    description:
      "Scan the QR code or enter the setup key in your authenticator app. Then enter the six-digit code it shows.",
    action: "Enable two-factor authentication",
  },
  disable: {
    title: "Remove authenticator",
    description: "Confirm your password and a verification code to remove your authenticator.",
    action: "Remove authenticator",
  },
  whatsapp: {
    title: "Set up WhatsApp verification",
    description: "Enter the phone number you use on WhatsApp, including its country code.",
    action: "Send WhatsApp code",
  },
  "whatsapp-code": {
    title: "Verify your WhatsApp account",
    description: "Enter the six-digit code Klaslane sent over WhatsApp.",
    action: "Verify WhatsApp",
  },
  "disable-whatsapp": {
    title: "Remove WhatsApp verification",
    description: "Confirm your password and a verification code to remove WhatsApp sign-in.",
    action: "Remove WhatsApp",
  },
  passkey: {
    title: "Set up a passkey",
    description: "Confirm your password, then save a passkey with your device or security key.",
    action: "Create passkey",
  },
  "disable-passkey": {
    title: "Remove passkey",
    description: "Confirm your password and an authenticator or recovery code to remove your passkey.",
    action: "Remove passkey",
  },
  replace: {
    title: "Generate new recovery codes",
    description: "Confirm your password and a code. The new codes will replace any unused codes.",
    action: "Generate codes",
  },
  codes: {
    title: "Save your recovery codes",
    description:
      "Keep these somewhere safe. Each code works once if you lose access to your usual verification method. This is the only time you can view this set.",
    action: "Done",
  },
};

export function TwoFactorSettings({
  authenticator,
  whatsapp,
  passkey,
}: {
  authenticator: boolean;
  whatsapp: string | null;
  passkey: boolean;
}) {
  const enabled = authenticator || Boolean(whatsapp) || passkey;
  const managementCodeLabel = authenticator ? "Authenticator or recovery code" : "Recovery code";
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function open(next: Step | null) {
    setError("");
    setStep(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!step || step.kind === "codes" || busy) return;
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get("current-password") ?? "");
    const code = String(fields.get("code") ?? "").trim();

    setBusy(true);
    setError("");
    try {
      if (step.kind === "identify") {
        open({ kind: "scan", setup: await api.setupAuthenticator(password, code || undefined) });
      } else if (step.kind === "whatsapp") {
        const phone = String(fields.get("whatsapp-contact") ?? "").trim();
        await api.sendWhatsAppSetup({
          phone,
          current_password: password,
          ...(code ? { code } : {}),
        });
        open({ kind: "whatsapp-code", phone });
      } else if (step.kind === "disable" || step.kind === "disable-whatsapp" || step.kind === "disable-passkey") {
        const user = await (step.kind === "disable"
          ? api.disableAuthenticator(password, code)
          : step.kind === "disable-whatsapp"
            ? api.disableWhatsApp(password, code)
            : api.disablePasskey(password, code));
        updateSignedInProfile(user);
        open(null);
        toast.success(
          step.kind === "disable" ? "Authenticator removed" : step.kind === "disable-whatsapp" ? "WhatsApp verification removed" : "Passkey removed",
        );
      } else {
        let result;
        if (step.kind === "passkey") {
          const { startRegistration } = await import("@simplewebauthn/browser");
          const optionsJSON = await api.setupPasskey(password, code || undefined);
          const credential = await startRegistration({ optionsJSON });
          result = await api.enablePasskey(credential);
        } else {
          result = step.kind === "scan"
            ? await api.enableAuthenticator(code)
            : step.kind === "whatsapp-code"
              ? await api.enableWhatsApp(step.phone, code)
              : await api.replaceRecoveryCodes(password, code);
        }
        updateSignedInProfile(result.user);
        if (result.recovery_codes.length) open({ kind: "codes", codes: result.recovery_codes });
        else {
          open(null);
          toast.success("Verification method added");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update two-factor authentication.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="factor-heading" className="rounded-xl border bg-card p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="factor-heading" className="flex items-center gap-2 text-lg font-bold">
          <ShieldCheck className="size-5 text-primary" aria-hidden="true" />
          Two-factor authentication
        </h2>
        <StatusPill status={enabled ? "active" : "paused"} label={enabled ? "Enabled" : "Off"} />
      </div>
      <div className="mt-4 space-y-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>Authenticator app</span>
          {authenticator ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto w-44"
              onClick={() => open({ kind: "disable" })}
            >
              Remove authenticator
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto w-44"
              onClick={() => open({ kind: "identify" })}
            >
              Set up authenticator
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <span>
            WhatsApp {whatsapp && <span className="text-muted-foreground">{whatsapp}</span>}
          </span>
          {whatsapp ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto w-44"
              onClick={() => open({ kind: "disable-whatsapp" })}
            >
              Remove WhatsApp
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto w-44"
              onClick={() => open({ kind: "whatsapp" })}
            >
              Set up WhatsApp
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <span>Passkey</span>
          <Button
            type="button"
            variant={passkey ? "ghost" : "outline"}
            size="sm"
            className="ml-auto w-44"
            onClick={() => open({ kind: passkey ? "disable-passkey" : "passkey" })}
          >
            {passkey ? "Remove passkey" : "Set up passkey"}
          </Button>
        </div>
        {enabled && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => open({ kind: "replace" })}
          >
            Generate new recovery codes
          </Button>
        )}
      </div>
      <Dialog
        open={step !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !busy) open(null);
        }}
      >
        {step && (
          <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-xl bg-card">
            <DialogHeader className="pr-6">
              <DialogTitle>{copy[step.kind].title}</DialogTitle>
              <DialogDescription>{copy[step.kind].description}</DialogDescription>
            </DialogHeader>
            {step.kind === "codes" ? (
              <RecoveryList codes={step.codes} done={() => open(null)} />
            ) : (
              <form key={step.kind} className="space-y-4" onSubmit={(event) => void submit(event)}>
                {step.kind === "scan" ? (
                  <div className="space-y-3">
                    <img
                      src={step.setup.qr_image}
                      alt="Scan this code with your authenticator app"
                      width={190}
                      height={190}
                      className="mx-auto rounded-lg border bg-card"
                    />
                    <div className="rounded-lg border bg-background px-3 py-2">
                      <p className="text-xs font-semibold">Setup key</p>
                      <code className="mt-1 block text-sm wrap-anywhere select-all">
                        {step.setup.secret}
                      </code>
                    </div>
                  </div>
                ) : (
                  step.kind !== "whatsapp-code" && (
                    <div className="space-y-2">
                      <Label htmlFor="factor-password">Current password</Label>
                      <PasswordInput
                        id="factor-password"
                        name="current-password"
                        autoComplete="current-password"
                        required
                      />
                    </div>
                  )
                )}
                {step.kind === "whatsapp" && (
                  <div className="space-y-2">
                    <Label htmlFor="whatsapp-contact">WhatsApp phone number</Label>
                    <Input
                      id="whatsapp-contact"
                      name="whatsapp-contact"
                      type="tel"
                      autoComplete="tel"
                      placeholder="+233…"
                      required
                      maxLength={32}
                    />
                  </div>
                )}
                {step.kind === "scan" || step.kind === "whatsapp-code" ? (
                  <AuthenticatorCode
                    id="factor-code"
                    recovery={false}
                    label={step.kind === "whatsapp-code" ? "WhatsApp code" : "Authenticator code"}
                  />
                ) : (
                  (step.kind === "identify" || step.kind === "whatsapp" || step.kind === "passkey" ? enabled : true) && (
                    <AuthenticatorCode id="factor-code" label={managementCodeLabel} />
                  )
                )}
                {error && (
                  <p
                    role="alert"
                    className="rounded-lg bg-destructive px-3 py-2 text-sm text-destructive-foreground"
                  >
                    {error}
                  </p>
                )}
                <DialogFooter className="gap-2">
                  {(step.kind === "scan" || step.kind === "whatsapp-code") && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => open({ kind: step.kind === "scan" ? "identify" : "whatsapp" })}
                    >
                      Start again
                    </Button>
                  )}
                  <Button
                    type="submit"
                    variant={
                      step.kind === "disable" || step.kind === "disable-whatsapp" || step.kind === "disable-passkey"
                        ? "destructive"
                        : "default"
                    }
                    disabled={busy}
                  >
                    {busy ? "Please wait…" : copy[step.kind].action}
                  </Button>
                </DialogFooter>
              </form>
            )}
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}

function RecoveryList({ codes, done }: { codes: string[]; done: () => void }) {
  const [status, setStatus] = useState("");

  async function copyCodes() {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setStatus("Recovery codes copied.");
    } catch {
      setStatus("You can select the codes or download them.");
    }
  }

  function downloadCodes() {
    const url = URL.createObjectURL(new Blob([codes.join("\n") + "\n"], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "klaslane-recovery-codes.txt";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-1 gap-2 rounded-lg border bg-background p-3 sm:grid-cols-2"
      >
        {codes.map((code) => (
          <li key={code} className="font-mono text-xs font-semibold tracking-wide select-all">
            {code}
          </li>
        ))}
      </ul>
      {status && (
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void copyCodes()}>
          <Copy /> Copy codes
        </Button>
        <Button type="button" variant="outline" onClick={downloadCodes}>
          <Download /> Download
        </Button>
        <Button type="button" className="ml-auto" onClick={done}>
          Done
        </Button>
      </div>
    </>
  );
}
