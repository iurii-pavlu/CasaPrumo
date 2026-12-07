import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Casa Prumo",
    short_name: "Casa Prumo",
    description: "Casa Prumo",
    start_url: "/goals",
    lang: "ru",
    display: "standalone",
    background_color: "#EEF1F4",
    theme_color: "#24302C",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
