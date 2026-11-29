import { api } from "@qali/backend/convex/_generated/api";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@qali/ui/components/input-group";
import { Spinner } from "@qali/ui/components/spinner";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useId, useState } from "react";

// Sign-in is Google-only and, for now, only Gmail accounts are invited, so
// the field takes the username and the domain is fixed.
const GMAIL_DOMAIN = "gmail.com";
const GMAIL_DOMAINS = new Set([GMAIL_DOMAIN, "googlemail.com"]);
const GMAIL_USERNAME = /^[a-z0-9][a-z0-9.+]{0,63}$/;

/** The full Gmail address for what was typed, or an error to show. Accepts a
 * bare username or a pasted Gmail address. */
function toGmailAddress(
  value: string,
): { email: string } | { error: string } {
  let username = value.trim().toLowerCase();
  const at = username.lastIndexOf("@");
  if (at >= 0) {
    if (!GMAIL_DOMAINS.has(username.slice(at + 1))) {
      return { error: "Only Gmail addresses can join for now." };
    }
    username = username.slice(0, at);
  }
  if (!GMAIL_USERNAME.test(username)) {
    return { error: "Enter your Gmail username." };
  }
  return { email: `${username}@${GMAIL_DOMAIN}` };
}

/**
 * Join the waitlist without leaving the login page. Shown when the backend
 * refuses a Google account that has no invite. The refused address isn't
 * passed back (it would have to ride in the URL), so the person types the
 * Gmail username they want to be invited at.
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
    const parsed = toGmailAddress(email);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await join({ email: parsed.email, source: "web-login" });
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
        Gmail username
      </label>
      <InputGroup data-disabled={submitting || undefined}>
        <InputGroupInput
          id={inputId}
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="username"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
          disabled={submitting}
        />
        {/* No vertical padding, so the suffix can't grow taller than the
            field, and a right inset equal to the button's top and bottom
            gap ((h-9 - h-7) / 2 = 0.25rem, minus the group's 1px border,
            which only the side padding adds to). */}
        <InputGroupAddon
          align="inline-end"
          className="gap-2 py-0 pr-[calc(0.25rem-1px)] has-[>button]:mr-0"
        >
          <InputGroupText>@{GMAIL_DOMAIN}</InputGroupText>
          <InputGroupButton
            type="submit"
            variant="secondary"
            size="sm"
            className="h-7 rounded-3xl bg-white px-3 text-neutral-900 shadow-xs hover:bg-white/85"
            disabled={submitting}
            aria-busy={submitting}
          >
            {submitting ? <Spinner /> : null}
            Join waitlist
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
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
