# Holidays

The official days of the holiday list (`src/lib/holidays.ts`, C-02) and where each date comes from. Checked on 27/12/2026 for 2027. The owner decides in Settings → «Компания» → «Праздники» on which of them the company works.

Only legal holidays (*feriados*) are listed. Optional days (*pontos facultativos*: Carnival Monday, Carnival in Blumenau, Ash Wednesday, the bridge day after Corpus Christi, 28 October, 24 and 31 December) are not: the owner adds the ones he wants closed.

## 2027

| Date | Day | Where | Source |
| --- | --- | --- | --- |
| 01/01 Fri | Confraternização Universal | Brazil | Law 10.607/2002, [Senate](https://legis.senado.leg.br/norma/552483/publicacao/15677132) |
| 26/03 Fri | Paixão de Cristo | Brazil | Named a national holiday by the federal calendar, Portaria MGI 11.460/2025 (for 2026); the date is Easter (28/03/2027) minus 2 days |
| 21/04 Wed | Tiradentes | Brazil | Law 10.607/2002 |
| 01/05 Sat | Dia do Trabalho | Brazil | Law 10.607/2002 |
| 07/09 Tue | Independência do Brasil | Brazil | Law 10.607/2002 |
| 12/10 Tue | Nossa Senhora Aparecida | Brazil | Law 6.802/1980, [Planalto](https://www.planalto.gov.br/ccivil_03/leis/l6802.htm) |
| 02/11 Tue | Finados | Brazil | Law 10.607/2002 |
| 15/11 Mon | Proclamação da República | Brazil | Law 10.607/2002 |
| 20/11 Sat | Consciência Negra | Brazil | Law 14.759/2023, [Planalto](https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2023/lei/l14759.htm) |
| 25/12 Sat | Natal | Brazil | Law 10.607/2002 |
| 15/08 Sun | Dia do Estado de Santa Catarina (11/08) | Santa Catarina | State law 12.906/2004 as amended by 13.408/2005, [ALESC](https://leis.alesc.sc.gov.br/html/2004/12906_2004_lei.html): on a weekday the holiday moves to the next Sunday |
| 28/11 Sun | Santa Catarina de Alexandria (25/11) | Santa Catarina | The same law and rule |
| 27/05 Thu | Corpus Christi | Blumenau | See «Not confirmed in full» |
| 02/09 Thu | Aniversário da cidade | Blumenau | See «Not confirmed in full» |
| 09/02 Tue | Carnaval | Balneário Camboriú | See «Not confirmed in full» |
| 27/05 Thu | Corpus Christi | Balneário Camboriú | The city's 2026 school calendar marks the day as *feriado* ([bc.sc.gov.br](https://antigo.bc.sc.gov.br/arquivos/conteudo_downloads/QH3JA6RP.pdf)); the date is Easter plus 60 days |
| 20/07 Tue | Aniversário da cidade | Balneário Camboriú | «feriado municipal» on the city's own site ([bc.sc.gov.br](https://www.bc.sc.gov.br/noticia/43241)) |

### Not confirmed in full

- **The federal calendar for 2027** was not published yet on 27/12/2026 (it usually comes out in the last days of December). The laws above do not depend on it.
- **State law 12.906/2004** was later consolidated (laws 16.719/2015 and 17.335/2017); those texts were not read. Both state days fall on Sundays in 2027, when the company is closed anyway.
- **Blumenau, both days:** the headlines of the city's own news call them *feriado*, but the city's site did not open and the text of the municipal law was not read. The Blumenau shop owners' union (Sindilojas) names municipal law 4.201/1993 for Corpus Christi.
- **Balneário Camboriú, Carnival Tuesday:** a municipal holiday by city decree 12.108/2025, as reported by the newspaper Página 3; the city's 2026 school calendar only calls it a recess, and no decree for 2027 was found. The card shows «сверьте с декретом города» on this day.

## Every December

1. Look for the new federal calendar (Portaria MGI), the state's and the two cities' decrees.
2. Add the next year's days to `officialHolidays` and a table here, with the source of each. A municipal day whose decree was not found gets `unconfirmed`.
3. Update the Easter check in `src/lib/holidays.test.ts`.

From November the «Праздники» card warns when the next year is missing. Until a release brings it, the owner can add the days himself.
