import { api } from "@qali/backend/convex/_generated/api";
import { Button } from "@qali/ui/components/button";
import { Input } from "@qali/ui/components/input";
import { Spinner } from "@qali/ui/components/spinner";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useId, useState } from "react";
import { z } from "zod";

const emailSchema = z.string().trim().email();

/**
 * Join the waitlist without leaving the login page. Shown when the backend
 * refuses a Google account that has no invite. The refused address isn't
 * passed back (it would have to ride in the URL), so the person types the
 * one they want to be invited at.
 */
export function JoinWaitlist() {
  const join = useMutation(api.domains.marketing.mutations.join);
  const inputId = useId();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setError("Enter a valid email address.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await join({ email: parsed.data, source: "web-login" });
      setJoined(true);
    } catch (caught) {
      const rateLimited =
        caught instanceof ConvexError &&
        (caught.data as { code?: string } | undefined)?.code ===
          "WAITLIST_RATE_LIMIT";
      setError(
        rateLimited
          ? "Too many sign-ups right now. Please try again in a bit."
          : "Couldn't add you to the waitlist. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (joined) {
    return (
      <p role="status" className="text-xs leading-snug text-muted-foreground">
        <span className="font-medium text-foreground">
          You&rsquo;re on the waitlist.
        </span>{" "}
        We&rsquo;ll email you when your invite is ready. Sign in with the
        Google account for that address.
      </p>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="flex flex-col gap-2"
    >
      <label htmlFor={inputId} className="sr-only">
        Email address
      </label>
      <div className="flex gap-2">
        <Input
          id={inputId}
          type="email"
          autoComplete="email"
          inputMode="email"
          placeholder="you@gmail.com"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
          disabled={submitting}
          className="h-9 flex-1"
        />
        <Button
          type="submit"
          variant="secondary"
          className="h-9 shrink-0 rounded-3xl"
          disabled={submitting}
          aria-busy={submitting}
        >
          {submitting ? <Spinner /> : null}
          Join waitlist
        </Button>
      </div>
      {error ? (
        <p
          id={`${inputId}-error`}
          role="alert"
          className="text-xs leading-snug text-destructive"
        >
          {error}
        </p>
      ) : null}
    </form>
  );
}
