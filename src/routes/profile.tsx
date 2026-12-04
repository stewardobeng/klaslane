import { createFileRoute } from "@tanstack/react-router";
import { Camera, KeyRound } from "lucide-react";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { toast } from "sonner";
import { AccountAvatar } from "@/components/app/AccountAvatar";
import { AppShell, RequireUser } from "@/components/app/AppShell";
import { AuthenticatorCode } from "@/components/app/AuthenticatorCode";
import { TwoFactorSettings } from "@/components/app/TwoFactorSettings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { api, type User } from "@/lib/api";
import { updateSignedInProfile, useSession } from "@/lib/session";

export const Route = createFileRoute("/profile")({
  head: () => ({ meta: [{ title: "Profile — Klaslane" }] }),
  component: () => (
    <RequireUser>
      <AppShell active="profile">
        <ProfilePage />
      </AppShell>
    </RequireUser>
  ),
});

const MAX_PHOTO_SIZE = 5 * 1024 * 1024;

function ProfilePage() {
  const { user } = useSession();
  if (!user) return null;

  return (
    <div className="max-w-5xl">
      <header className="mb-7">
        <h1 className="text-3xl font-bold tracking-tight sm:text-[2.65rem]">Profile</h1>
        <p className="mt-2 text-sm text-muted-foreground sm:text-base">
          Manage your account details and sign-in security.
        </p>
      </header>

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <ProfileDetails key={user.id} user={user} />
        <div className="space-y-5">
          <PasswordSettings
            key={user.id}
            twoFactorEnabled={user.two_factor_enabled}
            authenticator={user.authenticator_enabled ?? user.two_factor_enabled}
          />
          <TwoFactorSettings
            key={user.id}
            authenticator={user.authenticator_enabled ?? user.two_factor_enabled}
            whatsapp={user.whatsapp_phone_hint ?? null}
            passkey={user.passkey_enabled ?? false}
          />
        </div>
      </div>
    </div>
  );
}

function ProfileDetails({ user }: { user: User }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [nameError, setNameError] = useState("");
  const [photoError, setPhotoError] = useState("");

  async function updatePhoto(photo?: File) {
    if (savingPhoto) return;
    setPhotoError("");
    if (photo && photo.size > MAX_PHOTO_SIZE) {
      setPhotoError("Choose a photo smaller than 5 MB.");
      return;
    }
    setSavingPhoto(true);
    try {
      const result = photo ? await api.uploadAvatar(photo) : await api.removeAvatar();
      updateSignedInProfile(result);
      toast.success(photo ? "Profile photo updated" : "Profile photo removed");
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "Could not update your photo.");
    } finally {
      setSavingPhoto(false);
    }
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const [photo] = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (photo) void updatePhoto(photo);
  }

  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingName) return;
    setNameError("");
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setNameError("Enter at least two characters.");
      return;
    }
    setSavingName(true);
    try {
      const result = await api.updateProfile(trimmed);
      updateSignedInProfile(result);
      setName(result.name);
      toast.success("Name updated");
    } catch (err) {
      setNameError(err instanceof Error ? err.message : "Could not save your name.");
    } finally {
      setSavingName(false);
    }
  }

  return (
    <section aria-labelledby="details-heading" className="rounded-xl border bg-card p-5 sm:p-6">
      <h2 id="details-heading" className="text-lg font-bold">
        Account details
      </h2>
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <AccountAvatar user={user} className="size-16 rounded-xl text-xl" decorative={false} />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm font-semibold">Profile photo</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={savingPhoto}
              onClick={() => fileInput.current?.click()}
            >
              <Camera /> {savingPhoto ? "Updating…" : "Upload photo"}
            </Button>
            {user.avatar_url && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={savingPhoto}
                onClick={() => void updatePhoto()}
              >
                Remove photo
              </Button>
            )}
          </div>
          <input
            ref={fileInput}
            type="file"
            aria-label="Choose profile photo"
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={choosePhoto}
          />
          <p className="text-xs text-muted-foreground">JPEG, PNG, or WebP. Up to 5 MB.</p>
        </div>
      </div>
      {photoError && (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-destructive px-3 py-2 text-sm text-destructive-foreground"
        >
          {photoError}
        </p>
      )}
      <form className="mt-5 space-y-4 border-t pt-5" onSubmit={(event) => void saveName(event)}>
        <div className="space-y-2">
          <Label htmlFor="profile-name">Display name</Label>
          <Input
            id="profile-name"
            autoComplete="name"
            minLength={2}
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="profile-email">Email address</Label>
          <Input
            id="profile-email"
            type="email"
            value={user.email}
            readOnly
            className="bg-background"
          />
        </div>
        {nameError && (
          <p
            role="alert"
            className="rounded-lg bg-destructive px-3 py-2 text-sm text-destructive-foreground"
          >
            {nameError}
          </p>
        )}
        <Button type="submit" disabled={savingName || name.trim() === user.name}>
          {savingName ? "Saving…" : "Save name"}
        </Button>
      </form>
    </section>
  );
}

function PasswordSettings({
  twoFactorEnabled,
  authenticator,
}: {
  twoFactorEnabled: boolean;
  authenticator: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submission, setSubmission] = useState(0);

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const fields = new FormData(event.currentTarget);
    const currentPassword = String(fields.get("current-password") ?? "");
    const password = String(fields.get("new-password") ?? "");
    const code = String(fields.get("code") ?? "").trim();
    if (password !== fields.get("confirm-password")) {
      setError("The new passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await api.changePassword({
        current_password: currentPassword,
        new_password: password,
        ...(twoFactorEnabled && { code }),
      });
      setSubmission((value) => value + 1);
      toast.success("Password changed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change your password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="password-heading" className="rounded-xl border bg-card p-5 sm:p-6">
      <h2 id="password-heading" className="flex items-center gap-2 text-lg font-bold">
        <KeyRound className="size-5 text-primary" aria-hidden="true" /> Change password
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Changing your password signs out your other browsers.
      </p>
      <form
        key={submission}
        className="mt-4 space-y-4"
        onSubmit={(event) => void savePassword(event)}
      >
        <div className="space-y-2">
          <Label htmlFor="current-password">Current password</Label>
          <PasswordInput
            id="current-password"
            name="current-password"
            autoComplete="current-password"
            maxLength={200}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="new-password">New password</Label>
          <PasswordInput
            id="new-password"
            name="new-password"
            autoComplete="new-password"
            minLength={8}
            maxLength={200}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm-password">Confirm new password</Label>
          <PasswordInput
            id="confirm-password"
            name="confirm-password"
            autoComplete="new-password"
            minLength={8}
            maxLength={200}
            required
          />
        </div>
        {twoFactorEnabled && (
          <AuthenticatorCode
            id="password-verification-code"
            label={authenticator ? "Authenticator or recovery code" : "Recovery code"}
          />
        )}
        {error && (
          <p
            role="alert"
            className="rounded-lg bg-destructive px-3 py-2 text-sm text-destructive-foreground"
          >
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? "Changing…" : "Change password"}
        </Button>
      </form>
    </section>
  );
}
