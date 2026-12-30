import { useId, type ReactNode } from "react";
import { HardDrive, Server } from "lucide-react";
import { cn } from "@/lib/utils";

/** A rounded square whose corners ease into its sides instead of meeting them, on a 96px field. */
const TILE =
  "M94 48L93.9 65.3L93.7 70.8L93.4 74.8L92.9 77.9L92.2 80.6L91.4 82.9L90.5 84.8L89.3 86.5L88 88L86.5 89.3L84.8 90.5L82.9 91.4L80.6 92.2L77.9 92.9L74.8 93.4L70.8 93.7L65.3 93.9L48 94L30.7 93.9L25.2 93.7L21.2 93.4L18.1 92.9L15.4 92.2L13.1 91.4L11.2 90.5L9.5 89.3L8 88L6.7 86.5L5.5 84.8L4.6 82.9L3.8 80.6L3.1 77.9L2.6 74.8L2.3 70.8L2.1 65.3L2 48L2.1 30.7L2.3 25.2L2.6 21.2L3.1 18.1L3.8 15.4L4.6 13.1L5.5 11.2L6.7 9.5L8 8L9.5 6.7L11.2 5.5L13.1 4.6L15.4 3.8L18.1 3.1L21.2 2.6L25.2 2.3L30.7 2.1L48 2L65.3 2.1L70.8 2.3L74.8 2.6L77.9 3.1L80.6 3.8L82.9 4.6L84.8 5.5L86.5 6.7L88 8L89.3 9.5L90.5 11.2L91.4 13.1L92.2 15.4L92.9 18.1L93.4 21.2L93.7 25.2L93.9 30.7Z";

/** Which of the eight location colours a location wears. It follows from the slug, so it stays the same everywhere and every time. */
export function locationTone(slug: string) {
  let sum = 0;
  for (const character of slug) sum += character.codePointAt(0)!;
  return (sum % 8) + 1;
}

/** A location wherever it is named: its disk, or the server it is on, in the colour its slug gives it. The folder tree set the pattern. */
export function KagoLocationIcon({ slug, remote, className }: { slug: string; remote?: boolean; className?: string }) {
  const Icon = remote ? Server : HardDrive;
  return <Icon aria-hidden className={cn("shrink-0", className)} style={{ color: `var(--kago-app-${locationTone(slug)})` }} />;
}

/**
 * An app icon: a tile lit from above holding a white glyph that casts a shadow on it. The colour is `currentColor`;
 * the glyph is drawn on a 24px field with no colour of its own, and a part of it that lies behind is told by `fillOpacity`.
 */
export function KagoAppIcon({ className, children }: { className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <svg viewBox="0 0 96 96" aria-hidden className={cn("kago-app-icon shrink-0", className)}>
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" style={{ stopColor: "color-mix(in oklab, currentColor 72%, #ffffff)" }} />
        <stop offset="0.55" stopColor="currentColor" />
        <stop offset="1" style={{ stopColor: "color-mix(in oklab, currentColor 82%, #000000)" }} />
      </linearGradient>
      <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ffffff" stopOpacity={0.7} />
        <stop offset="0.5" stopColor="#ffffff" stopOpacity={0.08} />
      </linearGradient>
      <path d={TILE} fill={`url(#${id})`} />
      <path d={TILE} fill="none" stroke={`url(#${id}-rim)`} strokeWidth={2} transform="translate(1.4 1.4) scale(0.971)" />
      <g style={{ filter: "drop-shadow(0 2px 2px rgb(10 14 40 / 0.3))" }} transform="translate(20.4 20.4) scale(2.3)" fill="#ffffff" stroke="#ffffff" strokeWidth={0} strokeLinecap="round" strokeLinejoin="round">
        {children}
      </g>
    </svg>
  );
}

/** A location as a tile, where it stands on its own: the same colour as its small icon, with a drive or a server on it. */
export function KagoLocationTile({ slug, remote, className }: { slug: string; remote?: boolean; className?: string }) {
  return (
    <span className="flex shrink-0" style={{ color: `var(--kago-app-${locationTone(slug)})` }}>
      <KagoAppIcon className={className}>
        {remote ? (
          <path d="M5 3.5h14A2.5 2.5 0 0 1 21.5 6v3a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 9V6A2.5 2.5 0 0 1 5 3.5zm0 9h14a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 18v-3A2.5 2.5 0 0 1 5 12.5zM6.5 6.4a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2zm0 9a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2z" fillRule="evenodd" />
        ) : (
          <>
            <path d="M6.9 4.5h10.2a2.2 2.2 0 0 1 2.05 1.4L21.7 12.4H2.3L4.85 5.9A2.2 2.2 0 0 1 6.9 4.5z" fillOpacity={0.62} />
            <path d="M2.2 11.5h19.6v5.6a2.4 2.4 0 0 1-2.4 2.4H4.6a2.4 2.4 0 0 1-2.4-2.4zm4.3 2.9a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2zm3.7 0a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2z" fillRule="evenodd" />
          </>
        )}
      </KagoAppIcon>
    </span>
  );
}

/**
 * An app icon made of a picture that is someone else's: the same tile, in white, in either theme, as a logo is drawn
 * for a light ground far more often than for a dark one. The picture is left as it was made.
 */
export function KagoAppImage({ src, className, onError }: { src: string; className?: string; onError?: () => void }) {
  return (
    <svg viewBox="0 0 96 96" aria-hidden className={cn("kago-app-icon shrink-0", className)}>
      <path d={TILE} fill="#ffffff" />
      {/* Drawn as a picture, whatever it is: an SVG shown this way runs nothing and fetches nothing. */}
      <image href={src} x="15" y="15" width="66" height="66" preserveAspectRatio="xMidYMid meet" onError={onError} />
      <path d={TILE} fill="none" stroke="#141c40" strokeOpacity={0.12} strokeWidth={1.2} />
    </svg>
  );
}

/**
 * The mark of a shortcut that leads out of Kago, worn on the corner of its icon the way Windows marks a shortcut:
 * a small white card with an arrow that turns and leaves. It is the same in either theme, like the card it is.
 */
export function KagoShortcutMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("kago-shortcut-mark", className)}>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5" fill="#ffffff" stroke="#141c40" strokeOpacity={0.16} strokeWidth={1} />
      <path d="M7.2 17.6c0-5.2 3-8.4 8.4-8.6" fill="none" stroke="#3047d1" strokeWidth={2.4} strokeLinecap="round" />
      <path d="M12.6 5.6l4.6 3.4-4 4.2" fill="none" stroke="#3047d1" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
