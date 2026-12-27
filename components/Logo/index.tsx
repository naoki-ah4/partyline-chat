/** partyline のロゴ。1本の線の上に3人がいる吹き出し。`public/` のアイコンと同じ形。 */
export const Logo = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <path
      fill="var(--primary)"
      d="M9 2h14a8 8 0 0 1 8 8v8a8 8 0 0 1-8 8h-7.5l-6.3 4.7A1 1 0 0 1 7.6 29.9V25.9A8 8 0 0 1 1 18v-8a8 8 0 0 1 8-8z"
    />
    <path stroke="var(--on-primary)" strokeWidth={2.4} d="M1 14h30" />
    <g fill="var(--on-primary)">
      <circle cx={8} cy={14} r={3.2} />
      <circle cx={16} cy={14} r={3.2} />
      <circle cx={24} cy={14} r={3.2} />
    </g>
  </svg>
);
