import { HalftoneCmyk } from "@paper-design/shaders-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { Mascot } from "@/components/mascot";
import { OG_CARDS, type OgCard } from "@/seo";

import "../index.css";

/** One 1200×630 preview card: the homepage's sky card with the mascot, a
 * headline and a line under it. Kept beside the site so the cards follow its
 * look; scripts/render-og.swift snapshots each into public/. */
function Card({ card }: { card: OgCard }) {
  return (
    <div
      data-og-card={card.name}
      className="relative flex h-[630px] w-[1200px] overflow-hidden bg-background p-6 text-foreground"
    >
      <div className="relative flex-1 overflow-hidden rounded-[2rem] ring-1 ring-foreground/10">
        <div className="absolute inset-0 -top-24">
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
            webGlContextAttributes={{ preserveDrawingBuffer: true }}
            style={{ width: "100%", height: "100%", backgroundColor: "#FBFAF5" }}
          />
          <div className="hero-shader-fade absolute inset-0" />
        </div>
        <div className="pointer-events-none absolute inset-0 rounded-[2rem] inset-ring-2 inset-ring-white/60" />

        <div className="relative flex h-full flex-col items-center justify-center gap-6 px-16 text-center">
          <Mascot className="og-mascot shrink-0" />
          {card.eyebrow ? (
            <span className="rounded-full bg-muted px-4 py-1.5 text-lg font-medium text-muted-foreground ring ring-black/10">
              {card.eyebrow}
            </span>
          ) : null}
          <h1 className="font-display text-[5.25rem] leading-[1.02] font-medium tracking-tight text-balance">
            {card.headline}
          </h1>
          <p className="max-w-3xl text-[1.7rem] font-medium text-foreground/80 text-balance [text-shadow:0_1px_14px_rgb(255_255_255/0.9),0_0_3px_rgb(255_255_255/0.7)]">
            {card.subline}
          </p>
        </div>
      </div>
    </div>
  );
}

function OgPage() {
  const name = new URLSearchParams(location.search).get("card");
  const cards = name ? OG_CARDS.filter((c) => c.name === name) : OG_CARDS;
  return (
    <div className="flex flex-col gap-10">
      {cards.map((card) => (
        <Card key={card.name} card={card} />
      ))}
    </div>
  );
}

createRoot(document.getElementById("app")!).render(
  <StrictMode>
    <OgPage />
  </StrictMode>,
);
