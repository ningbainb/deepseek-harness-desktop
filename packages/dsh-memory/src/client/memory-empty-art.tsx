export function MemoryEmptyArt({
  variant,
  className,
}: {
  variant: 'empty' | 'search' | 'pending'
  className?: string
}) {
  const accent = 'var(--dsw-alias-state-business-primary, #4d78e8)'
  const cardFill = 'var(--dsw-alias-bg-layer-1, #ffffff)'
  const softFill = `color-mix(in srgb, ${accent} 11%, ${cardFill})`
  const tintFill = `color-mix(in srgb, ${accent} 18%, ${cardFill})`
  const mutedBar = `color-mix(in srgb, ${accent} 26%, transparent)`
  const subtleBar = `color-mix(in srgb, ${accent} 14%, transparent)`
  const orbitStroke = `color-mix(in srgb, ${accent} 34%, transparent)`
  const subtleStroke = `color-mix(in srgb, ${accent} 58%, transparent)`

  return (
    <svg
      className={className}
      viewBox="0 0 180 112"
      width={116}
      height={72}
      fill="none"
      aria-hidden="true"
    >
      {/* Subtle orbital ring */}
      <ellipse
        cx="90"
        cy="60"
        rx="64"
        ry="34"
        stroke={orbitStroke}
        strokeWidth="1.2"
        strokeDasharray="3.5 4.5"
      />

      {variant === 'empty' && (
        <>
          {/* Back index card */}
          <rect x="34" y="28" width="90" height="54" rx="8" fill={softFill} stroke={subtleStroke} strokeWidth="1.15" />
          {/* Front index card */}
          <rect x="48" y="36" width="94" height="56" rx="8" fill={cardFill} stroke={accent} strokeWidth="1.4" />
          {/* Bookmark pin / notch */}
          <path
            d="M124 36V53L118.5 49L113 53V36"
            fill={tintFill}
            stroke={accent}
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          {/* Placeholder memory lines */}
          <rect x="60" y="48" width="44" height="4" rx="2" fill={mutedBar} />
          <rect x="60" y="57" width="66" height="3.2" rx="1.6" fill={subtleBar} />
          <rect x="60" y="64" width="54" height="3.2" rx="1.6" fill={subtleBar} />
          {/* Scope tag pill */}
          <rect x="60" y="75" width="24" height="8" rx="4" fill={softFill} stroke={subtleStroke} strokeWidth="1.15" />
          <circle cx="131" cy="79" r="3" fill={mutedBar} />
          {/* Ambient sparkle + dots */}
          <path
            d="M31 74L33 69L35 74L40 76L35 78L33 83L31 78L26 76Z"
            fill={tintFill}
            stroke={accent}
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <circle cx="151" cy="36" r="2.6" stroke={orbitStroke} strokeWidth="1.2" />
          <circle cx="148" cy="84" r="1.8" fill={mutedBar} />
        </>
      )}

      {variant === 'search' && (
        <>
          {/* Memory note card */}
          <rect x="36" y="29" width="84" height="56" rx="8" fill={cardFill} stroke={subtleStroke} strokeWidth="1.35" />
          <rect x="47" y="42" width="42" height="4" rx="2" fill={mutedBar} />
          <rect x="47" y="51" width="58" height="3.2" rx="1.6" fill={subtleBar} />
          <rect x="47" y="58" width="46" height="3.2" rx="1.6" fill={subtleBar} />
          <rect x="47" y="69" width="22" height="7" rx="3.5" stroke={orbitStroke} strokeWidth="1.15" />
          {/* Magnifying glass */}
          <circle cx="116" cy="58" r="19" fill={softFill} stroke={accent} strokeWidth="1.5" />
          <circle cx="116" cy="58" r="12.5" fill={cardFill} stroke={subtleStroke} strokeWidth="1.15" />
          <path d="M111 58H121" stroke={mutedBar} strokeWidth="1.8" strokeLinecap="round" />
          <path d="M130 72L143 85" stroke={accent} strokeWidth="2.4" strokeLinecap="round" />
          {/* Ambient dot */}
          <circle cx="31" cy="40" r="2" fill={mutedBar} />
          <circle cx="146" cy="34" r="2.5" stroke={orbitStroke} strokeWidth="1.2" />
        </>
      )}

      {variant === 'pending' && (
        <>
          {/* Tray base */}
          <path
            d="M42 62L49 41C50 38.8 52 37.5 54.4 37.5H125.6C128 37.5 130 38.8 131 41L138 62V82C138 85.3 135.3 88 132 88H48C44.7 88 42 85.3 42 82V62Z"
            fill={cardFill}
            stroke={accent}
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path
            d="M42 63H70L75 70H105L110 63H138"
            fill={softFill}
            stroke={accent}
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          {/* Floating suggestion note */}
          <rect x="64" y="23" width="52" height="30" rx="6" fill={cardFill} stroke={subtleStroke} strokeWidth="1.25" />
          <rect x="73" y="32" width="28" height="3.2" rx="1.6" fill={mutedBar} />
          <rect x="73" y="39" width="34" height="2.8" rx="1.4" fill={subtleBar} />
          {/* Check seal badge */}
          <circle cx="136" cy="32" r="10" fill={tintFill} stroke={accent} strokeWidth="1.35" />
          <path d="M131.5 32.2L134.6 35.2L140.8 29" stroke={accent} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="34" cy="46" r="2.2" fill={mutedBar} />
        </>
      )}
    </svg>
  )
}
