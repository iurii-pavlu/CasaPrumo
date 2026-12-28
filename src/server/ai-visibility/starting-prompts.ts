import type { AiPromptValue } from "@/lib/ai-visibility";

const BLU = "blumenau";
const BC = "balneario-camboriu";
const pt = (citySlug: string, service: string, text: string): AiPromptValue => ({
  text,
  service,
  citySlug,
  lang: "pt",
  segment: "B2C",
});

/**
 * The 14 questions a new installation starts with (docs/BACKEND.md §22.1: 12 in Portuguese and 2 in
 * English, across the services and both cities, one of them B2B). A proposal: the owner loads them
 * once in Settings → «Маркетинг» and edits them there.
 */
export const startingPrompts: readonly AiPromptValue[] = [
  pt(BLU, "Cortineiro", "Quem instala cortineiro em Blumenau?"),
  pt(BC, "Cortinas", "Quais são os melhores instaladores de cortinas em Balneário Camboriú?"),
  pt(BLU, "Persianas", "Qual empresa instala persianas em Blumenau?"),
  pt(BC, "Cortina motorizada", "Quem instala cortina motorizada em Balneário Camboriú?"),
  pt(BLU, "Suporte de TV", "Preciso instalar a TV na parede em Blumenau. Quem faz esse serviço?"),
  pt(BC, "Suporte de TV", "Quem instala suporte de TV em Balneário Camboriú?"),
  pt(BC, "Porcelanato", "Quem fura porcelanato sem trincar para instalar suportes em Balneário Camboriú?"),
  pt(BLU, "Prateleiras", "Quem instala prateleiras e nichos em Blumenau?"),
  pt(BLU, "Montagem de móveis", "Montador de móveis de confiança em Blumenau: quem você recomenda?"),
  pt(BC, "Montagem de móveis", "Montador de móveis em Balneário Camboriú com boas avaliações"),
  pt(BLU, "Lavagem", "Quem faz lavagem de fachada e calçada com alta pressão em Blumenau?"),
  {
    ...pt(
      BLU,
      "Parceria",
      "Sou designer de interiores em Blumenau. Qual empresa instala cortinas e persianas para os meus clientes?",
    ),
    segment: "B2B",
  },
  {
    ...pt(BC, "Cortinas", "Who can install curtains in an apartment in Balneário Camboriú, Brazil?"),
    lang: "en",
  },
  { ...pt(BLU, "Suporte de TV", "Which company does TV wall mounting in Blumenau, Brazil?"), lang: "en" },
];
