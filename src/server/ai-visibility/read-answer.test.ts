import { describe, expect, it } from "vitest";
import { plainText, readAnswer } from "./read-answer";

// C-25: every company and address below is invented.

const ours = { phone: "+55 47 99999-0000" };
const read = (text: string, cited: { url: string; title: string }[] = []) =>
  readAnswer({ text, cited }, ours);

const numbered = `Aqui estão algumas opções em Blumenau:

1. **Cortinas Exemplo A** – Rua Exemplo, 10. Telefone: (47) 3333-0001
   - **Avaliação:** 4,8
2. **[Decor Exemplo C](https://decor-c.example/)**: instala cortineiros e persianas.
3. **Casa Prumo Instalações** (Instagram @casa_prumo)
4. Persianas Exemplo B - loja e instalação

Dicas:
- **Peça orçamentos** a pelo menos três empresas.
- **Verifique avaliações** no Google.`;

describe("reading an assistant's answer (C-25)", () => {
  it("finds us, our place and the others in a numbered list, without details and advice", () => {
    expect(read(numbered)).toMatchObject({
      mentioned: true,
      position: 3,
      competitors: ["Cortinas Exemplo A", "Decor Exemplo C", "Persianas Exemplo B"],
    });
  });

  it("reads headings and bold bullets as lists too", () => {
    expect(
      read(
        "### 1. Cortinas Exemplo A\nTelefone…\n\n### 2. Decor Exemplo C\nSite…\n\n### Como escolher\n1. Compare preços",
      ).competitors,
    ).toEqual(["Cortinas Exemplo A", "Decor Exemplo C"]);
    expect(
      read(
        "Opções:\n- **Cortinas Exemplo A**: boa nota\n- **Endereço:** Rua Exemplo\n- atendimento rápido\n* **Casa Prumo** faz também",
      ),
    ).toMatchObject({ mentioned: true, position: 2, competitors: ["Cortinas Exemplo A"] });
  });

  it("gives no place when the answer is not a list", () => {
    expect(read("Em Blumenau, a **Casa Prumo** instala cortineiros.")).toMatchObject({
      mentioned: true,
      position: null,
      competitors: [],
    });
  });

  it("knows us by name in any spelling, by the phone, and by a cited page of ours", () => {
    for (const text of [
      "CASA PRUMO",
      "a Casa  Prumo",
      "Casa **Prumo**",
      "casaprumo.com.br",
      "@casa_prumo",
      "ligue (47) 99999-0000",
      "+5547999990000",
    ])
      expect(read(text).mentioned, text).toBe(true);
    for (const url of [
      "https://www.instagram.com/casa_prumo/",
      "https://casaprumo.com.br/cortinas",
      "https://wa.me/5547999990000",
    ])
      expect(read("Há poucas opções.", [{ url, title: "" }]).mentioned, url).toBe(true);
    expect(
      read("Há poucas opções.", [{ url: "https://guia.example/x", title: "Casa Prumo | Guia" }]).mentioned,
    ).toBe(true);
  });

  it("does not take others for us", () => {
    for (const text of [
      "Casa do Prumo",
      "Prumo Engenharia",
      "Casa Prumos",
      "ligue (47) 99999-0001",
      "CEP 89010-000",
      "",
    ])
      expect(read(text).mentioned, text).toBe(false);
    for (const url of [
      "https://www.instagram.com/casa_prumo_sp/",
      "https://guia.example/casa-prumo",
      "https://casaprumo.guia.example/",
    ])
      expect(read("Nada.", [{ url, title: "" }]).mentioned, url).toBe(false);
    // Without a phone in Settings a number says nothing.
    expect(readAnswer({ text: "ligue (47) 99999-0000", cited: [] }, { phone: null }).mentioned).toBe(false);
  });

  it("keeps no address, handle or repeated name as a competitor, and at most ten", () => {
    expect(
      read("1. **www.exemplo.com.br**\n2. **@exemplo**\n3. **Loja Exemplo**\n4. **loja exemplo**")
        .competitors,
    ).toEqual(["Loja Exemplo"]);
    const many = Array.from({ length: 14 }, (_, i) => `${i + 1}. **Loja Exemplo ${i + 1}**`).join("\n");
    expect(read(many).competitors).toHaveLength(10);
  });

  it("keeps an excerpt of at most 300 characters, around our name when it stands further on", () => {
    const long = `${"Muitas empresas atendem a região. ".repeat(20)}A Casa Prumo instala trilhos 😀 ${"e persianas ".repeat(60)}`;
    const { excerpt } = read(long);
    expect([...excerpt].length).toBeLessThanOrEqual(300);
    expect(excerpt).toContain("Casa Prumo instala trilhos 😀");
    expect(read("Sem nomes.").excerpt).toBe("Sem nomes.");
    expect([...read("a".repeat(900)).excerpt]).toHaveLength(300);
  });

  it("shows markdown as plain words", () => {
    expect(plainText("## Opções\n**Loja** ([site](https://a.example/x))  , `ok`")).toBe(
      "Opções Loja (site), ok",
    );
  });
});
