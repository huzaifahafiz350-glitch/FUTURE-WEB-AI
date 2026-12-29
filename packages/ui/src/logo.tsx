const BUBBLE = 'M20 4H44C52.8 4 60 11.2 60 20V38C60 46.8 52.8 54 44 54H25L10.6 61.5C8.7 62.5 6.5 61 6.7 58.9L7.3 50.7C5.2 47.3 4 42.9 4 38V20C4 11.2 11.2 4 20 4Z'
const LETTER = 'M20 16.5H44A3.75 3.75 0 0 1 44 24H27.5V26.75H34.5A3.75 3.75 0 0 1 34.5 34.25H27.5V40A3.75 3.75 0 0 1 20 40Z'

/** A speech bubble with an F that moves forward. The dot is the assistant, always on. */
export function Mark({ size = 32, inverted = false, live = false }: { size?: number; inverted?: boolean; live?: boolean }) {
  const [a, b] = inverted ? ['#0b0b0a', '#ffd60a'] : ['#ffd60a', '#0b0b0a']
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="shrink-0">
      <path d={BUBBLE} fill={a} /><path d={LETTER} fill={b} />
      <circle cx="44.3" cy="30.5" r="4" fill={b}>{live && <animate attributeName="opacity" values="1;.15;1" dur="1.1s" repeatCount="indefinite" />}</circle>
    </svg>
  )
}
export function Logo({ name = 'Future Web AI', image, size = 32, inverted }: { name?: string; image?: string | null; size?: number; inverted?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2.5">
      {image ? <img src={image} alt="" style={{ height: size, maxWidth: size * 3.5 }} className="shrink-0 object-contain" /> : <Mark size={size} inverted={inverted} />}
      <span className="truncate font-display font-bold tracking-tight" style={{ fontSize: size * 0.62, lineHeight: 1.3 }}>{name}</span>
    </span>
  )
}
export const LoadingScreen = ({ label = 'Loading' }: { label?: string }) => (
  <div role="status" className="grid min-h-dvh place-items-center bg-ground"><div className="grid justify-items-center gap-4"><Mark size={56} live /><span className="text-sm text-soft">{label}</span></div></div>
)
