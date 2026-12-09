export function EmptyStateWhaleArt({
  className,
  width = 144,
  height = 90,
}: {
  className?: string
  width?: number
  height?: number
}) {
  const accent = 'var(--dsw-alias-state-business-primary, #4d78e8)'
  const cardFill = 'var(--dsw-alias-bg-layer-1, #ffffff)'
  const bodyFill = `color-mix(in srgb, ${accent} 14%, ${cardFill})`
  const flipperBackFill = `color-mix(in srgb, ${accent} 24%, ${cardFill})`
  const flipperFrontFill = `color-mix(in srgb, ${accent} 18%, ${cardFill})`
  const softFill = `color-mix(in srgb, ${accent} 12%, transparent)`
  const mutedBar = `color-mix(in srgb, ${accent} 26%, transparent)`
  const orbitStroke = `color-mix(in srgb, ${accent} 32%, transparent)`
  const subtleStroke = `color-mix(in srgb, ${accent} 58%, transparent)`

  return (
    <svg
      className={className}
      viewBox="0 0 320 200"
      width={width}
      height={height}
      fill="none"
      aria-hidden="true"
    >
      {/* Connection orbit arcs behind cards and whale */}
      <ellipse
        cx="160"
        cy="118"
        rx="102"
        ry="46"
        stroke={orbitStroke}
        strokeWidth="1.2"
        strokeDasharray="3.5 4.5"
      />
      <path
        d="M168 158C190 132 214 116 244 116"
        stroke={orbitStroke}
        strokeWidth="1.2"
        strokeDasharray="3.5 4.5"
      />

      {/* Card 1 (left) */}
      <rect x="41" y="109" width="74" height="44" rx="7" fill={softFill} />
      <rect x="38" y="106" width="74" height="44" rx="7" fill={cardFill} stroke={accent} strokeWidth="1.25" />
      <rect x="47" y="115" width="38" height="3.2" rx="1.6" fill={mutedBar} />
      <rect x="47" y="122" width="50" height="2.8" rx="1.4" fill={softFill} />
      <rect x="47" y="135" width="18" height="7" rx="3.5" stroke={subtleStroke} strokeWidth="1.15" />

      {/* Card 2 (bottom-center) */}
      <rect x="126" y="141" width="74" height="44" rx="7" fill={softFill} />
      <rect x="123" y="138" width="74" height="44" rx="7" fill={cardFill} stroke={accent} strokeWidth="1.25" />
      <rect x="132" y="147" width="40" height="3.2" rx="1.6" fill={mutedBar} />
      <rect x="132" y="154" width="52" height="2.8" rx="1.4" fill={softFill} />
      <rect x="132" y="167" width="18" height="7" rx="3.5" stroke={subtleStroke} strokeWidth="1.15" />
      <circle cx="184" cy="170.5" r="3.2" fill={mutedBar} />

      {/* Card 3 (right) */}
      <rect x="211" y="103" width="74" height="44" rx="7" fill={softFill} />
      <rect x="208" y="100" width="74" height="44" rx="7" fill={cardFill} stroke={accent} strokeWidth="1.25" />
      <rect x="217" y="109" width="42" height="3.2" rx="1.6" fill={mutedBar} />
      <rect x="217" y="116" width="48" height="2.8" rx="1.4" fill={softFill} />
      <rect x="217" y="129" width="18" height="7" rx="3.5" stroke={subtleStroke} strokeWidth="1.15" />
      <circle cx="269" cy="132.5" r="3.2" fill={mutedBar} />

      {/* Far pectoral flipper behind body */}
      <path
        d="M214 77C217 91 213 102 206 105C202 106 200 101 203 91C205 84 206 79 205 74"
        fill={flipperBackFill}
        stroke={accent}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Main whale silhouette */}
      <path
        d="M248 21C252 24 252 30 248 39C236 65 215 89 183 97C152 105 123 94 102 74C92 64 78 60 66 57C56 54 48 49 46 39C54 43 62 47 71 48C72 37 78 26 88 21C88 33 85 43 81 51C95 57 113 61 131 58C136 58 139 54 142 50C144 54 147 56 152 55C175 49 194 31 221 24C233 21 244 19 248 21Z"
        fill={bodyFill}
        stroke={accent}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Ventral throat belly patch & subtle grooves */}
      <path
        d="M248 28C236 59 216 84 185 93C175 96 164 96 155 94C178 88 206 67 248 28Z"
        fill={cardFill}
      />
      <path
        d="M174 91C194 84 216 64 242 35M186 92C204 83 224 64 245 38"
        stroke={orbitStroke}
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      <path
        d="M248 23C228 45 210 61 190 70"
        stroke={subtleStroke}
        strokeWidth="1.2"
        strokeLinecap="round"
      />

      {/* Front pectoral flipper */}
      <path
        d="M181 74C174 87 162 103 152 108C149 109 148 104 152 96C157 86 164 76 171 69"
        fill={flipperFrontFill}
        stroke={accent}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Eye dot */}
      <circle cx="204" cy="48" r="2.7" fill={accent} />

      {/* Minimalist ambient bubbles */}
      <circle cx="256" cy="70" r="3.5" stroke={orbitStroke} strokeWidth="1.2" />
      <circle cx="268" cy="83" r="1.8" fill={mutedBar} />
      <circle cx="52" cy="171" r="2.4" stroke={orbitStroke} strokeWidth="1.2" />
    </svg>
  )
}
