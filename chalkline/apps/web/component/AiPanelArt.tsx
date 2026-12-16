"use client";
import { Caveat, Space_Grotesk } from "next/font/google";

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
  display: "swap",
});
const caveat = Caveat({
  subsets: ["latin"],
  weight: "600",
  variable: "--font-caveat",
  display: "swap",
});

/** Space Grotesk for the panel, Caveat for the art's hand-written labels. */
export const panelFonts = `${spaceGrotesk.variable} ${caveat.variable}`;

const CHALK = "#d6d9de";
const LABEL = "#c3c7ce";

// the same pencil as the sign-in sketch, drawn in chalk
const pencil = (
  id: string,
  warpSeed: number,
  scale: number,
  grainSeed: number,
  alpha: string,
) => (
  <filter id={id} x="-15%" y="-15%" width="130%" height="130%">
    <feTurbulence
      type="fractalNoise"
      baseFrequency="0.02"
      numOctaves={2}
      seed={warpSeed}
      result="warp"
    />
    <feDisplacementMap
      in="SourceGraphic"
      in2="warp"
      scale={scale}
      xChannelSelector="R"
      yChannelSelector="G"
      result="wob"
    />
    <feTurbulence
      type="fractalNoise"
      baseFrequency="0.9"
      numOctaves={1}
      seed={grainSeed}
      result="grain"
    />
    <feColorMatrix
      in="grain"
      type="matrix"
      values={`0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${alpha}`}
      result="mask"
    />
    <feComposite in="wob" in2="mask" operator="in" />
  </filter>
);

/**
 * The panel's background, the whole height of it: a messy scribble just above
 * the text box, whose trail loops up past the headline into a paper plane at
 * the top. Full strength on an empty chat; once there's a conversation it
 * fades and the trail stops moving, so it never competes with the text.
 */
export function AiPanelArt({
  accent,
  quiet,
}: {
  accent: string;
  quiet: boolean;
}) {
  return (
    <svg
      aria-hidden
      className={quiet ? "ai-art-still" : undefined}
      viewBox="0 0 380 780"
      preserveAspectRatio="xMidYMid meet"
      fill="none"
      style={{
        position: "absolute",
        top: 40,
        left: 0,
        width: "100%",
        height: "calc(100% - 40px)",
        opacity: quiet ? 0.3 : 1,
        pointerEvents: "none",
        zIndex: -1,
      }}
    >
      <defs>
        {pencil("ai-pa", 3, 5, 8, "2.6 0 0 0 -0.55")}
        {pencil("ai-pb", 11, 7, 21, "2.8 0 0 0 -0.8")}
        <filter id="ai-gr" x="-10%" y="-20%" width="120%" height="140%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.85"
            numOctaves={1}
            seed={5}
            result="grain"
          />
          <feColorMatrix
            in="grain"
            type="matrix"
            values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  2.4 0 0 0 -0.35"
            result="mask"
          />
          <feComposite in="SourceGraphic" in2="mask" operator="in" />
        </filter>
        <pattern
          id="ai-hatch"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(-40)"
        >
          <line x1="0" y1="0" x2="0" y2="6" stroke={CHALK} strokeWidth="1" />
        </pattern>
        <g
          id="ai-lines"
          stroke={CHALK}
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M62 590 C 42 570, 72 546, 92 562 C 114 580, 76 608, 58 586 C 44 566, 88 554, 100 576 C 110 596, 66 610, 72 578 C 76 558, 116 566, 104 590 C 94 608, 52 598, 64 572" />
          <path d="M50 550 L42 540 M110 546 L118 536 M120 602 L130 610" />
          <path d="M252 102 L332 68 L304 128 L288 108 Z M288 108 L332 68 M288 108 L292 124 L304 128" />
          <path d="M220 124 L242 116 M214 138 L234 132 M230 150 L246 144" />
        </g>
      </defs>
      <g opacity="0.62">
        <g stroke={CHALK} strokeOpacity="0.3">
          <circle cx="160" cy="40" r="1.5" />
          <circle cx="56" cy="96" r="1.5" />
          <circle cx="350" cy="190" r="1.5" />
          <circle cx="30" cy="330" r="1.5" />
          <circle cx="210" cy="420" r="1.5" />
          <circle cx="340" cy="560" r="1.5" />
          <circle cx="180" cy="640" r="1.5" />
        </g>
        <path
          className="ai-trail"
          d="M122 580 C 170 566, 200 540, 230 512 C 262 482, 300 500, 286 526 C 272 552, 228 530, 246 498 C 262 468, 330 440, 346 380 C 360 320, 352 260, 316 226 C 270 186, 150 210, 100 180 C 60 156, 96 118, 150 124 C 186 128, 214 120, 246 110"
          stroke={accent}
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray="6 9"
          filter="url(#ai-pa)"
        />
        <use href="#ai-lines" filter="url(#ai-pa)" opacity="0.92" />
        <use href="#ai-lines" filter="url(#ai-pb)" opacity="0.5" />
        <g filter="url(#ai-pa)" opacity="0.3">
          <path d="M288 108 L332 68 L304 128 Z" fill="url(#ai-hatch)" />
        </g>
        <g
          filter="url(#ai-gr)"
          fill={LABEL}
          fontSize="21"
          style={{ fontFamily: "var(--font-caveat), cursive", fontWeight: 600 }}
        >
          <text x="134" y="610">
            a messy thought
          </text>
          <text x="52" y="476" fontSize="19" transform="rotate(-6 120 470)">
            loop it around a bit
          </text>
          <text
            x="232"
            y="180"
            fill={accent}
            fontSize="23"
            transform="rotate(-4 280 174)"
          >
            off it goes!
          </text>
        </g>
      </g>
    </svg>
  );
}

/** The empty chat's headline, in the middle of the panel, on a soft dark patch so the trail stays behind it. */
export function AiPanelHero({
  accent,
  line,
  muted,
}: {
  accent: string;
  line: string;
  muted: string;
}) {
  return (
    <div
      style={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        padding: "0 12px",
        textAlign: "center",
        background:
          "radial-gradient(ellipse 75% 22% at 50% 50%, rgba(24, 26, 31, 0.92) 40%, rgba(24, 26, 31, 0) 100%)",
      }}
    >
      <h2
        style={{
          margin: 0,
          fontWeight: 600,
          fontSize: 26,
          lineHeight: 1.15,
          letterSpacing: "-0.04em",
        }}
      >
        What are we{" "}
        <span
          style={{
            position: "relative",
            display: "inline-block",
            isolation: "isolate",
          }}
        >
          sketching?
          <svg
            viewBox="0 0 120 16"
            preserveAspectRatio="none"
            aria-hidden
            style={{
              position: "absolute",
              left: "-4%",
              bottom: -2,
              width: "108%",
              height: 10,
              zIndex: -1,
            }}
          >
            <path
              d="M3 9 C 28 4, 58 12, 84 7 S 112 5, 117 8"
              fill="none"
              stroke={accent}
              strokeWidth="2.4"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d="M10 12 C 40 9, 70 13, 104 10"
              fill="none"
              stroke={accent}
              strokeWidth="1.3"
              strokeLinecap="round"
              opacity="0.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </span>
      </h2>
      <p style={{ margin: 0, maxWidth: 290, color: muted, lineHeight: 1.5 }}>
        {line}
      </p>
    </div>
  );
}
