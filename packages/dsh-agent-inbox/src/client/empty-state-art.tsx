export function InboxEmptyArt({
  variant,
  className,
}: {
  variant: 'approvals' | 'changes' | 'activity'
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
      width={120}
      height={74}
      fill="none"
      aria-hidden="true"
    >
      <ellipse
        cx="90"
        cy="60"
        rx="66"
        ry="35"
        stroke={orbitStroke}
        strokeWidth="1.2"
        strokeDasharray="3.5 4.5"
      />

      {variant === 'approvals' && (
        <>
          {/* Inbox tray backdrop */}
          <path
            d="M42 63L49 43C50 40.6 52.2 39 54.8 39H125.2C127.8 39 130 40.6 131 43L138 63V83C138 86.3 135.3 89 132 89H48C44.7 89 42 86.3 42 83V63Z"
            fill={cardFill}
            stroke={subtleStroke}
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M42 64H70L75 71H105L110 64H138"
            fill={softFill}
            stroke={subtleStroke}
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          {/* Centered shield + check seal */}
          <path
            d="M90 21L109 28.5V43.5C109 55.2 100.8 63.4 90 67C79.2 63.4 71 55.2 71 43.5V28.5L90 21Z"
            fill={tintFill}
            stroke={accent}
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M83.2 44L87.8 48.6L97.5 38.8"
            stroke={accent}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="32" cy="48" r="2.2" fill={mutedBar} />
          <circle cx="148" cy="42" r="2.6" stroke={orbitStroke} strokeWidth="1.2" />
        </>
      )}

      {variant === 'changes' && (
        <>
          {/* Diff file card */}
          <rect x="44" y="26" width="92" height="62" rx="8" fill={cardFill} stroke={accent} strokeWidth="1.35" />
          <rect x="44" y="26" width="92" height="16" rx="8" fill={softFill} />
          <path d="M44 42H136" stroke={subtleStroke} strokeWidth="1.15" />
          {/* Git branch nodes inside top bar */}
          <circle cx="57" cy="34" r="2.4" fill={accent} />
          <circle cx="71" cy="34" r="2.4" fill={tintFill} stroke={accent} strokeWidth="1.2" />
          <path d="M59.4 34H68.6" stroke={accent} strokeWidth="1.2" />
          {/* Clean lines inside document */}
          <rect x="55" y="51" width="48" height="3.6" rx="1.8" fill={mutedBar} />
          <rect x="55" y="59" width="66" height="3.2" rx="1.6" fill={subtleBar} />
          <rect x="55" y="67" width="40" height="3.2" rx="1.6" fill={subtleBar} />
          {/* Quiet check badge at bottom-right */}
          <circle cx="129" cy="79" r="11" fill={tintFill} stroke={accent} strokeWidth="1.4" />
          <path d="M124.2 79.2L127.6 82.6L134 76" stroke={accent} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="32" cy="72" r="2.4" stroke={orbitStroke} strokeWidth="1.2" />
          <circle cx="148" cy="34" r="1.9" fill={mutedBar} />
        </>
      )}

      {variant === 'activity' && (
        <>
          {/* Activity timeline cards */}
          <rect x="39" y="29" width="102" height="24" rx="7" fill={softFill} stroke={subtleStroke} strokeWidth="1.2" />
          <circle cx="52" cy="41" r="3.4" fill={cardFill} stroke={accent} strokeWidth="1.35" />
          <rect x="62" y="37" width="44" height="3.4" rx="1.7" fill={mutedBar} />
          <rect x="62" y="43.5" width="28" height="2.6" rx="1.3" fill={subtleBar} />

          <rect x="39" y="59" width="102" height="26" rx="7" fill={cardFill} stroke={accent} strokeWidth="1.35" />
          <path
            d="M49 72H54.5L57.2 66.5L60.2 77L62.8 72H68"
            stroke={accent}
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <rect x="75" y="67.5" width="46" height="3.6" rx="1.8" fill={mutedBar} />
          <rect x="75" y="74" width="32" height="2.8" rx="1.4" fill={subtleBar} />
          <path
            d="M148 31L150 26L152 31L157 33L152 35L150 40L148 35L143 33Z"
            fill={tintFill}
            stroke={accent}
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
          <circle cx="31" cy="74" r="2.2" fill={mutedBar} />
        </>
      )}
    </svg>
  )
}
