/** City names in Portuguese, as `cities.name` keeps them and as Google Maps reads them. */
import type { CityId } from "@/demo/types";

export const cityNamePt: Readonly<Record<CityId, string>> = {
  blumenau: "Blumenau",
  "balneario-camboriu": "Balneário Camboriú",
  itajai: "Itajaí",
  itapema: "Itapema",
  florianopolis: "Florianópolis",
};
