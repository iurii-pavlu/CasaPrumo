/** Blurred, stylised SC coast behind the app window (from docs/mockups/Main.dc.html). */
export function MapBackground() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none fixed -inset-8 h-[calc(100%+4rem)] w-[calc(100%+4rem)] blur-[6px]"
    >
      <rect width="1440" height="900" fill="#8FB0C2" />
      <path
        d="M0 0H900C880 120 960 200 930 320C905 430 990 520 960 640C935 760 1010 830 990 900H0Z"
        fill="#C9D6BE"
      />
      <path d="M0 0H560C520 220 610 420 540 900H0Z" fill="#B7C9AB" />
      <path
        d="M60 650C300 560 520 610 720 520C820 480 900 470 960 470"
        stroke="#F1ECE0"
        strokeWidth="12"
        fill="none"
      />
      <path d="M880 0C870 300 900 600 940 900" stroke="#F1ECE0" strokeWidth="9" fill="none" />
      <g fill="#ECE6D9">
        <rect x="250" y="560" width="40" height="34" />
        <rect x="300" y="590" width="56" height="40" />
        <rect x="240" y="610" width="44" height="52" />
        <rect x="350" y="640" width="38" height="30" />
        <rect x="880" y="400" width="26" height="70" />
        <rect x="912" y="430" width="22" height="90" />
        <rect x="890" y="500" width="30" height="60" />
        <rect x="860" y="470" width="18" height="44" />
      </g>
    </svg>
  );
}
