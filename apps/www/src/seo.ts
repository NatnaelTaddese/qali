/** Each page's title, description and link-preview card.
 *
 * The site is a single-page app, so link previews (iMessage, Slack, X,
 * LinkedIn) never run its JavaScript: they read only the HTML the server
 * sends. The `seoPages` plugin in vite.config.ts writes these tags into
 * index.html and into one <page>.html per path, which Cloudflare serves at
 * the bare path (/changelog → changelog.html). Routes set only the document
 * title, for in-app navigation.
 *
 * Images are 1200×630 JPEGs in public/ (the halftone grain makes PNGs
 * several times larger), rendered from og.html by `bun run og`; re-render
 * after changing a card. */

export const SITE_URL = "https://myqali.com";

export interface OgCard {
  /** The card's name, and its file: public/og-<name>.jpg ("home" is og.jpg). */
  name: string;
  eyebrow?: string;
  headline: string;
  subline: string;
  alt: string;
}

export interface PageMeta {
  path: string;
  title: string;
  description: string;
  card: OgCard;
}

const HOME_CARD: OgCard = {
  name: "home",
  eyebrow: "Now in beta for Google Calendar",
  headline: "One calendar for all of your time.",
  subline: "Every calendar, booking and reminder in a single week, on the web and on your Mac.",
  alt: "The qali mascot over a blue sky, above the line “One calendar for all of your time.”",
};

const CHANGELOG_CARD: OgCard = {
  name: "changelog",
  eyebrow: "qali for Mac",
  headline: "What’s new in qali",
  subline: "Every release of the Mac app, newest first.",
  alt: "The qali mascot over a blue sky, above the title “What’s new in qali”.",
};

export const OG_CARDS: OgCard[] = [HOME_CARD, CHANGELOG_CARD];

export const PAGES: PageMeta[] = [
  {
    path: "/",
    title: "qali — one place to plan your time",
    description:
      "qali brings your Google calendars, booking links, reminders and time zones into one planner, on the web and on your Mac.",
    card: HOME_CARD,
  },
  {
    path: "/changelog",
    title: "Changelog — qali for Mac",
    description:
      "What’s new in qali for Mac, release by release: tasks and Todoist, time zones, booking links, reminders and more.",
    card: CHANGELOG_CARD,
  },
  {
    path: "/privacy",
    title: "Privacy Policy — qali",
    description:
      "How qali accesses, uses, stores, shares, protects, and deletes your Google Calendar and contacts data.",
    card: HOME_CARD,
  },
  {
    path: "/terms",
    title: "Terms of Service — qali",
    description: "The terms that govern your use of qali.",
    card: HOME_CARD,
  },
];

export function pageFor(path: string): PageMeta {
  return PAGES.find((p) => p.path === path) ?? PAGES[0]!;
}

/** The image path for a card, under public/. */
export function cardImagePath(card: OgCard): string {
  return card.name === "home" ? "/og.jpg" : `/og-${card.name}.jpg`;
}

/** A route's head: just the title, since the rest is in the served HTML. */
export function routeHead(path: string) {
  return { meta: [{ title: pageFor(path).title }] };
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** The <head> tags for a page, as HTML. */
export function headTags(page: PageMeta): string {
  const url = `${SITE_URL}${page.path === "/" ? "/" : page.path}`;
  const image = `${SITE_URL}${cardImagePath(page.card)}`;
  const tag = (attr: "name" | "property", key: string, content: string) =>
    `<meta ${attr}="${key}" content="${escapeAttr(content)}" />`;
  return [
    `<title>${escapeAttr(page.title)}</title>`,
    tag("name", "description", page.description),
    `<link rel="canonical" href="${url}" />`,
    tag("property", "og:type", "website"),
    tag("property", "og:site_name", "qali"),
    tag("property", "og:url", url),
    tag("property", "og:title", page.title),
    tag("property", "og:description", page.description),
    tag("property", "og:image", image),
    tag("property", "og:image:width", "1200"),
    tag("property", "og:image:height", "630"),
    tag("property", "og:image:alt", page.card.alt),
    tag("name", "twitter:card", "summary_large_image"),
    tag("name", "twitter:title", page.title),
    tag("name", "twitter:description", page.description),
    tag("name", "twitter:image", image),
    tag("name", "twitter:image:alt", page.card.alt),
  ].join("\n    ");
}
