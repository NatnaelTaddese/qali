import { api } from "@qali/backend/convex/_generated/api";
import { GMAIL_DOMAIN, toGmailAddress } from "@qali/domain/gmail";
import { HalftoneCmyk } from "@paper-design/shaders-react";
import { Button } from "@qali/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@qali/ui/components/input-group";
import { cn } from "@qali/ui/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { motion, useReducedMotion, useScroll, useTransform } from "motion/react";
import { useId, useState } from "react";
import type { CSSProperties } from "react";

import { DrumHeadline } from "@/components/day/drum-headline";
import { FeatureGrid } from "@/components/features/feature-grid";
import { useInViewOnce } from "@/components/features/lib";
import { Mascot } from "@/components/mascot";

const SITE_URL = "https://myqali.com";
const OG_TITLE = "qali — one place to plan your time";
const OG_DESCRIPTION =
  "qali brings your Google calendars, booking links, reminders and time zones into one planner, on the web and on your Mac.";
// Wire an absolute og:image now; drop the 1200×630 card at public/og.png later.
const OG_IMAGE = `${SITE_URL}/og.png`;

export const Route = createFileRoute("/")({
  component: LandingPage,
  head: () => ({
    meta: [
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "qali" },
      { property: "og:url", content: `${SITE_URL}/` },
      { property: "og:title", content: OG_TITLE },
      { property: "og:description", content: OG_DESCRIPTION },
      { property: "og:image", content: OG_IMAGE },
      {
        property: "og:image:alt",
        content: "qali — one place to plan your time, for Google Calendar",
      },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: OG_TITLE },
      { name: "twitter:description", content: OG_DESCRIPTION },
      { name: "twitter:image", content: OG_IMAGE },
    ],
    links: [{ rel: "canonical", href: `${SITE_URL}/` }],
  }),
});

function LandingPage() {
  return (
    <main className="min-h-svh bg-background text-foreground">
      <Hero />
      <FeatureGrid />
      <Waitlist />
      <Footer />
    </main>
  );
}

/** What the hero's headline spins through before it settles on "all of
 * your time": everything qali puts on the one calendar. */
const HERO_PHRASES = [
  "work.",
  "home.",
  "side projects.",
  "every Google account.",
  "booking links.",
  "time zones.",
];

/** How far the page scrolls while the hero card grows to full size. */
const HERO_GROW_SCROLL = 360;
/** The card's starting scale, before any scroll. */
const HERO_START_SCALE = 0.92;
/** Scroll range and travel for the sky's parallax drift. */
const SKY_DRIFT_SCROLL = 720;
const SKY_DRIFT_PX = 120;

function Hero() {
  // Scroll-driven, not viewport-driven: the card scales from slightly inset
  // to full size over the first few hundred pixels of scroll and holds there,
  // while the sky drifts down more slowly than the page. Motion values write
  // transforms directly, so no React re-render runs per scroll frame. Reduced
  // motion gets the resting frame.
  const reduce = useReducedMotion();
  const { scrollY } = useScroll();
  const scale = useTransform(
    scrollY,
    [0, HERO_GROW_SCROLL],
    [reduce ? 1 : HERO_START_SCALE, 1],
  );
  const skyY = useTransform(
    scrollY,
    [0, SKY_DRIFT_SCROLL],
    [0, reduce ? 0 : SKY_DRIFT_PX],
  );

  return (
    // Content-sized rather than viewport-sized: a `min-h-svh` hero reflows
    // whenever a mobile browser's small and dynamic viewports disagree, which
    // reads as a flicker as the toolbar collapses. The sky is clipped inside a
    // rounded card that lines up with the feature grid below.
    // `z-10` keeps the card's ring and drop shadow above the next section's
    // background, which would otherwise paint over whatever spills past the
    // card's bottom edge.
    <section className="relative z-10 bg-background px-4 pt-6 pb-2 sm:px-6 sm:pt-10 sm:pb-8 lg:pt-14">
      {/* The scaled stage. The clipped card, its frame and the copy all scale
          together; overflow and rounding live on the card child rather than
          here so the frame can paint outside the clip. */}
      <motion.div
        data-mascot-stage
        style={{ scale }}
        className="relative mx-auto max-w-[96rem] origin-top"
      >
        {/* The card: the sky clipped to the rounded box. The sky is oversized
            so its parallax travel never exposes an edge. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-3xl"
        >
          <motion.div
            style={{ y: skyY, scale: 1.12 }}
            className="absolute inset-0"
          >
          <HalftoneCmyk
          speed={0}
          size={0.08}
          gridNoise={0.16}
          type="ink"
          softness={1}
          contrast={1}
          gainC={0.3}
          gainM={0}
          gainY={0.2}
          gainK={0}
          floodC={0.15}
          floodM={0}
          floodY={0}
          floodK={0}
          scale={1}
          image="/hero-halftone.png"
          grainSize={0.5}
          fit="cover"
          colorBack="#00000000"
          colorC="#00B4FF"
          colorM="#FC519F"
          colorY="#FFD800"
          colorK="#231F20"
          style={{ width: "100%", height: "100%", backgroundColor: "#FBFAF5" }}
          />
            <div className="hero-shader-fade absolute inset-0" />
          </motion.div>
        </div>
        {/* The frame, a sibling above the card rather than a child. Firefox
            doesn't apply a rounded clip (overflow or clip-path) to a WebGL
            canvas, so the sky's square corners showed past the card's radius,
            and nothing inside the clip can cover them because the clip does
            trim ordinary children. From outside, this rounded div's flat
            1rem outer shadow paints the page background into exactly those
            corner regions; the outer ring and drop shadow are listed ahead of
            it so they paint on top, and the inset ring is the inner
            highlight. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 rounded-3xl ring-1 ring-foreground/10 shadow-[0_24px_60px_-28px_rgba(24,20,40,0.35),0_0_0_1rem_var(--background)] inset-ring-2 inset-ring-white/60 dark:ring-white/10 dark:inset-ring-white/10"
        />
        {/* One column, one gap: the mascot, eyebrow, title, subline and
            button all sit the same distance apart. */}
        {/* Phones anchor the stack to the bottom of a fixed-height card, so
            the copy sits over the white clouds where it reads best and the
            sky stays open above; wider screens keep the top-anchored stack. */}
        <div className="relative z-10 flex min-h-[54rem] flex-col items-center justify-end gap-5 px-5 pt-16 pb-14 text-center sm:min-h-0 sm:justify-start sm:gap-6 sm:px-6 sm:pt-48 sm:pb-32 lg:pt-64 lg:pb-44">
          <Mascot className="shrink-0" />
          <span
            className="hero-reveal rounded-full bg-muted px-3 py-1 text-xs font-medium text-muted-foreground ring ring-black/10"
            style={{ "--hero-delay": "0.35s" } as CSSProperties}
          >
            Now in beta for Google Calendar
          </span>
          <DrumHeadline
            lead="One calendar for"
            phrases={HERO_PHRASES}
            final="all of your time."
            delay={0.6}
            preview={false}
            settledClassName="chroma-sweep-once"
            // Full width, so the drum's window fits the longest phrase, not
            // just "One calendar for"; on phones the size follows the screen
            // (capped at 2.1rem) so "every Google account." fits even at 320.
            className="w-full max-w-3xl font-display text-[min(2.1rem,8vw)] font-medium tracking-tight sm:text-6xl"
          />
          {/* Over the sky, not the page: the muted grey washed out against
              blue and cloud, so it takes the heading's ink a touch lighter
              with a soft white glow behind the letters. */}
          <p
            className="hero-reveal-blur max-w-xl text-base font-medium text-foreground/80 text-balance [text-shadow:0_1px_14px_rgb(255_255_255/0.9),0_0_3px_rgb(255_255_255/0.7)] sm:text-lg"
            style={{ "--hero-delay": "0.7s" } as CSSProperties}
          >
            Every calendar, booking and reminder in a single week, on the web
            and on your Mac.
          </p>
          <div
            className="hero-reveal-blur flex flex-wrap items-center justify-center gap-3"
            style={{ "--hero-delay": "0.9s" } as CSSProperties}
          >
            <Button size="lg" onClick={() => scrollToId("waitlist")}>
              Request an invite
            </Button>
          </div>
        </div>
      </motion.div>
    </section>
  );
}

const APP_LOGIN_URL = "https://calendar.myqali.com/login";

function Waitlist() {
  const join = useMutation(api.domains.marketing.mutations.join);
  const inputId = useId();
  const [username, setUsername] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joinedAs, setJoinedAs] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const parsed = toGmailAddress(username);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await join({ email: parsed.email, source: "www" });
      setJoinedAs(parsed.email);
    } catch (caught) {
      const rateLimited =
        caught instanceof ConvexError &&
        (caught.data as { code?: string } | undefined)?.code ===
          "WAITLIST_RATE_LIMIT";
      setError(
        rateLimited
          ? "Too many requests right now. Please try again in a bit."
          : "Something went wrong. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  // Same header stack as the feature section: eyebrow, chroma display title
  // that sweeps in as it scrolls into view, muted subline.
  const title = useInViewOnce<HTMLHeadingElement>();

  return (
    <section
      id="waitlist"
      className="relative flex flex-col items-center overflow-hidden bg-background px-6 pb-14 pt-10 text-center sm:pb-20 sm:pt-14"
    >
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-4">
        <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium text-muted-foreground ring ring-black/10">
          Invite-only
        </span>
        <h2
          ref={title.ref}
          className={cn(
            "chroma-text font-display text-3xl font-medium tracking-tight text-balance pb-[0.12em] -mb-[0.12em] sm:text-5xl",
            title.inView && "chroma-text-reveal",
          )}
        >
          Request an invite
        </h2>
        <p className="max-w-lg text-lg text-muted-foreground text-balance">
          qali is invite-only while we open the doors. Leave your Gmail and
          we&rsquo;ll email your invite as soon as there&rsquo;s room.
        </p>
      </div>
      {joinedAs ? (
        <p role="status" className="mt-8 max-w-md text-sm text-muted-foreground text-balance">
          <span className="font-medium text-foreground">
            You&rsquo;re on the list.
          </span>{" "}
          We&rsquo;ll email your invite to {joinedAs}.
        </p>
      ) : (
        <form
          onSubmit={handleSubmit}
          noValidate
          className="mt-8 flex w-full max-w-md flex-col gap-2 text-left"
        >
          <label htmlFor={inputId} className="sr-only">
            Gmail username
          </label>
          {/* Button inside the field: the suffix has no vertical padding so it
              can't outgrow the field, and its right inset matches the button's
              top and bottom gap ((h-11 - h-9) / 2, minus the 1px border). */}
          <InputGroup
            className="h-11"
            data-disabled={submitting || undefined}
          >
            <InputGroupInput
              id={inputId}
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="username"
              value={username}
              onChange={(event) => {
                setUsername(event.target.value);
                if (error) setError(null);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${inputId}-error` : undefined}
              disabled={submitting}
              className="pl-4 text-base md:text-base"
            />
            <InputGroupAddon
              align="inline-end"
              className="gap-2 py-0 pr-[calc(0.25rem-1px)] has-[>button]:mr-0"
            >
              <InputGroupText className="text-base">@{GMAIL_DOMAIN}</InputGroupText>
              <InputGroupButton
                type="submit"
                variant="default"
                size="sm"
                className="h-9 rounded-3xl px-4"
                disabled={submitting}
                aria-busy={submitting}
              >
                {submitting ? "Sending…" : "Request invite"}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          {error ? (
            <p
              id={`${inputId}-error`}
              role="alert"
              className="pl-4 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}
        </form>
      )}
      <p className="mt-4 text-sm text-muted-foreground">
        Already invited?{" "}
        <a
          href={APP_LOGIN_URL}
          className="font-medium text-foreground underline underline-offset-4 transition-colors hover:text-foreground/70"
        >
          Sign in
        </a>
      </p>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-border/50 px-6 py-10">
      <div className="mx-auto flex max-w-4xl flex-col items-center gap-4 text-center sm:flex-row sm:justify-between sm:text-left">
        <div className="flex items-center gap-2">
          <svg
            viewBox="0 0 236 236"
            className="size-6 shrink-0 text-foreground"
            fill="none"
            aria-hidden
            focusable="false"
          >
            <path
              d="M40 118 C36 66 74 30 122 32 C172 34 202 74 196 122 C193 147 181 158 176 176 C171 195 176 214 156 216 C141 217 137 201 128 199 C119 197 113 208 101 209 C86 210 80 197 73 180 C67 165 51 158 45 141 C41 129 40 124 40 118 Z"
              fill="currentColor"
            />
            <rect x="80" y="88" width="28" height="54" rx="14" fill="var(--background)" />
            <rect x="128" y="92" width="28" height="54" rx="14" fill="var(--background)" />
          </svg>
          <span className=" -ml-3 font-display text-xl font-bold tracking-tight text-foreground">
            ali
          </span>
        </div>
        <div className="flex flex-col items-center gap-3 text-sm text-muted-foreground sm:flex-row sm:gap-6">
          <nav className="flex items-center gap-6">
            <a href="/changelog" className="transition-colors hover:text-foreground">
              Changelog
            </a>
            <a href="/privacy" className="transition-colors hover:text-foreground">
              Privacy
            </a>
            <a href="/terms" className="transition-colors hover:text-foreground">
              Terms
            </a>
          </nav>
          <span>© {new Date().getFullYear()} qali</span>
        </div>
      </div>
    </footer>
  );
}

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
}
