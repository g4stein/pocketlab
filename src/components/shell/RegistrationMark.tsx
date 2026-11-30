/** PocketLab registration mark (same geometry as public/logo.svg, inherits currentColor). */
export function RegistrationMark({ size = 24, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden
      className={className}
      fill="none"
      stroke="currentColor"
    >
      <rect x="6.5" y="6.5" width="51" height="51" rx="3" strokeWidth="3" />
      <path d="M6.5 20h4M6.5 44h4M53.5 20h4M53.5 44h4M20 6.5v4M44 6.5v4M20 53.5v4M44 53.5v4" strokeWidth="2" />
      <circle cx="32" cy="32" r="12" strokeWidth="3" />
      <path d="M32 14v10M32 40v10M14 32h10M40 32h10" strokeWidth="3" strokeLinecap="square" />
      <rect x="29" y="29" width="6" height="6" fill="currentColor" stroke="none" />
    </svg>
  );
}
