import type { SVGProps } from "react";

interface SfIconProps extends SVGProps<SVGSVGElement> {
  size?: number;
  filled?: boolean;
}

/**
 * SF Symbols style: photo.on.rectangle / photo.on.rectangle.fill
 */
export function SfLibraryIcon({ size = 24, filled = false, ...rest }: SfIconProps) {
  if (filled) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
        {/* Back tilted frame */}
        <path
          d="M5.4 4.2h10.2c1.1 0 2 .9 2 2v.6H8.2c-1.8 0-3.2 1.4-3.2 3.2v6.6h-.4c-1.1 0-2-.9-2-2V7.2c0-1.65 1.15-3 2.8-3Z"
          fill="currentColor"
          opacity="0.48"
        />
        {/* Front solid photo frame */}
        <rect x="6.5" y="7.5" width="15" height="12.5" rx="2.6" fill="currentColor" />
        {/* Cutout sun & mountain */}
        <circle cx="11.2" cy="11.6" r="1.45" fill="var(--tabbar-cutout, #ffffff)" />
        <path
          d="M8.4 17.8l3.5-3.9c.35-.38.94-.4 1.31-.04l1.55 1.48 2.15-2.34c.38-.42 1.04-.4 1.4.04l1.5 1.84v2.92H8.4Z"
          fill="var(--tabbar-cutout, #ffffff)"
        />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
      <path
        d="M5 16.2h-.3A2.2 2.2 0 0 1 2.5 14V6.7a2.2 2.2 0 0 1 2.2-2.2h9.8a2.2 2.2 0 0 1 2.2 2.2v.6"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="6.5"
        y="7.5"
        width="14.75"
        height="12"
        rx="2.4"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <circle cx="11.1" cy="11.5" r="1.25" fill="currentColor" />
      <path
        d="M7.5 17.5l3.7-3.9c.36-.38.96-.4 1.34-.04l1.5 1.42 2.1-2.24c.38-.41 1.03-.39 1.38.04l2.7 3.25"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * SF Symbols style: map / map.fill
 */
export function SfMapIcon({ size = 24, filled = false, ...rest }: SfIconProps) {
  if (filled) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
        <path
          d="M3.2 6.2a1.4 1.4 0 0 1 .93-1.32l4.4-1.57c.15-.05.31-.08.47-.08v15.44c-.16 0-.32.03-.47.08l-3.7 1.32A1.2 1.2 0 0 1 3.2 18.9V6.2Z"
          fill="currentColor"
        />
        <path
          d="M10.2 3.45l3.6 1.3v15.8l-3.6-1.3V3.45Z"
          fill="currentColor"
          opacity="0.72"
        />
        <path
          d="M15 4.75l4.17-1.49a1.2 1.2 0 0 1 1.63 1.13v12.7c0 .59-.38 1.12-.93 1.32l-4.4 1.57c-.15.05-.31.08-.47.08V4.75Z"
          fill="currentColor"
        />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
      <path
        d="M9 4.2L3.8 6.05a1.2 1.2 0 0 0-.8 1.13v11.6c0 .84.84 1.42 1.62 1.13L9 18.3l6 2.1 5.2-1.85a1.2 1.2 0 0 0 .8-1.13V5.82c0-.84-.84-1.42-1.62-1.13L15 6.3 9 4.2Z"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M9 4.2v14.1M15 6.3v14.1" stroke="currentColor" strokeWidth="1.55" />
    </svg>
  );
}

/**
 * SF Symbols style: heart.square / heart.square.fill (Memories / For You, replacing AI sparkles)
 */
export function SfMemoriesIcon({ size = 24, filled = false, ...rest }: SfIconProps) {
  if (filled) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
        <rect x="3" y="3.5" width="18" height="17" rx="4.2" fill="currentColor" />
        <path
          d="M12 16.55c-.22 0-.43-.07-.62-.2-2.77-1.92-4.63-3.68-4.63-5.65 0-1.62 1.24-2.85 2.8-2.85.97 0 1.87.48 2.45 1.27.58-.79 1.48-1.27 2.45-1.27 1.56 0 2.8 1.23 2.8 2.85 0 1.97-1.86 3.73-4.63 5.65-.19.13-.4.2-.62.2Z"
          fill="var(--tabbar-cutout, #ffffff)"
        />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
      <rect
        x="3.25"
        y="3.75"
        width="17.5"
        height="16.5"
        rx="3.9"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <path
        d="M12 15.85c-.17 0-.34-.06-.49-.16-2.36-1.64-3.96-3.17-3.96-4.82 0-1.36 1.04-2.4 2.36-2.4.85 0 1.61.44 2.09 1.12.48-.68 1.24-1.12 2.09-1.12 1.32 0 2.36 1.04 2.36 2.4 0 1.65-1.6 3.18-3.96 4.82-.15.1-.32.16-.49.16Z"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * SF Symbols style: safari / safari.fill (Discover)
 */
export function SfDiscoverIcon({ size = 24, filled = false, ...rest }: SfIconProps) {
  if (filled) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
        <circle cx="12" cy="12" r="9.2" fill="currentColor" />
        <path
          d="M15.85 8.15l-2.1 5.6-5.6 2.1 2.1-5.6 5.6-2.1Z"
          fill="var(--tabbar-cutout, #ffffff)"
        />
        <circle cx="12" cy="12" r="1.15" fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
      <circle cx="12" cy="12" r="8.85" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M15.45 8.55l-1.92 4.98-4.98 1.92 1.92-4.98 4.98-1.92Z"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="0.9" fill="currentColor" />
    </svg>
  );
}

/**
 * SF Symbols style: ellipsis (three dots for circular settings button)
 */
export function SfEllipsisIcon({ size = 18, ...rest }: Omit<SfIconProps, "filled">) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" {...rest}>
      <circle cx="4.5" cy="10" r="1.65" fill="currentColor" />
      <circle cx="10" cy="10" r="1.65" fill="currentColor" />
      <circle cx="15.5" cy="10" r="1.65" fill="currentColor" />
    </svg>
  );
}
