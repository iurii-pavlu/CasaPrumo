/** Static stand-in for the Banco Inter Pix QR (real charge in Phase B). */
export function PixQrPlaceholder({ label }: { label: string }) {
  return (
    <svg role="img" aria-label={label} width="96" height="96" viewBox="0 0 24 24" className="shrink-0">
      <rect width="24" height="24" fill="#FFFFFF" />
      <path d="M1 1h7v7H1zM16 1h7v7h-7zM1 16h7v7H1z" fill="none" stroke="#1C252D" strokeWidth="1.4" />
      <path
        d="M3 3h3v3H3zM18 3h3v3h-3zM3 18h3v3H3zM10 2h2v2h-2zM12 6h2v2h-2zM10 10h4v2h-4zM16 10h2v4h-2zM20 12h2v2h-2zM10 14h2v4h-2zM14 16h4v2h-4zM18 20h4v2h-4zM12 20h2v2h-2z"
        fill="#1C252D"
      />
    </svg>
  );
}
