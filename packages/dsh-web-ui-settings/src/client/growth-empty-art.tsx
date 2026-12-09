export function GrowthEmptyWhaleArt({
  className,
  width = 128,
  height = 80,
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
  const tintFill = `color-mix(in srgb, ${accent} 18%, ${cardFill})`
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
      {/* Orbital arc framing the growth chart & whale */}
      <ellipse
        cx="160"
        cy="122"
        rx="106"
        ry="48"
        stroke={orbitStroke}
        strokeWidth="1.2"
        strokeDasharray="3.5 4.5"
      />

      {/* Left-center 30-day Growth Trend Card */}
      <rect x="49" y="108" width="132" height="68" rx="9" fill={softFill} />
      <rect x="45" y="104" width="132" height="68" rx="9" fill={cardFill} stroke={accent} strokeWidth="1.35" />
      <rect x="57" y="115" width="44" height="3.6" rx="1.8" fill={mutedBar} />
      <rect x="148" y="113" width="18" height="7" rx="3.5" fill={softFill} stroke={subtleStroke} strokeWidth="1.1" />
      {/* Subtle baseline grid */}
      <path d="M57 156H165" stroke={orbitStroke} strokeWidth="1.1" strokeLinecap="round" />
      <path d="M57 141H165" stroke={softFill} strokeWidth="1" strokeDasharray="3 3" />
      {/* Ascending growth trajectory curve & milestone nodes */}
      <path
        d="M60 154C77 152 87 141 102 142C118 143 128 128 143 127C150 126.5 157 123 163 119"
        stroke={accent}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="80" cy="147" r="3" fill={cardFill} stroke={accent} strokeWidth="1.4" />
      <circle cx="118" cy="137" r="3" fill={cardFill} stroke={accent} strokeWidth="1.4" />
      <circle cx="162" cy="119.5" r="3.4" fill={accent} />

      {/* Right-side Milestone Check Card (Memory / Skill check pills) */}
      <rect x="195" y="116" width="84" height="58" rx="9" fill={softFill} />
      <rect x="191" y="112" width="84" height="58" rx="9" fill={cardFill} stroke={accent} strokeWidth="1.3" />
      {/* Pill row 1 (checked) */}
      <circle cx="206" cy="128" r="5" fill={tintFill} stroke={accent} strokeWidth="1.25" />
      <path d="M203.7 128.2L205.4 129.9L208.5 126.6" stroke={accent} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="216" y="126.2" width="46" height="3.5" rx="1.75" fill={mutedBar} />
      {/* Pill row 2 (checked) */}
      <circle cx="206" cy="143" r="5" fill={tintFill} stroke={accent} strokeWidth="1.25" />
      <path d="M203.7 143.2L205.4 144.9L208.5 141.6" stroke={accent} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="216" y="141.2" width="38" height="3.5" rx="1.75" fill={softFill} />
      {/* Bottom mini badge */}
      <rect x="201" y="155" width="32" height="7" rx="3.5" fill={softFill} stroke={subtleStroke} strokeWidth="1.1" />
      <circle cx="261" cy="158.5" r="3" fill={mutedBar} />

      {/* Far pectoral flipper behind whale */}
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

      <circle cx="204" cy="48" r="2.7" fill={accent} />

      <circle cx="256" cy="70" r="3.5" stroke={orbitStroke} strokeWidth="1.2" />
      <circle cx="268" cy="83" r="1.8" fill={mutedBar} />
      <circle cx="34" cy="144" r="2.4" stroke={orbitStroke} strokeWidth="1.2" />
    </svg>
  )
}
