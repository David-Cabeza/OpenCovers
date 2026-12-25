import type { Locale } from "../src/messages";

/** How each language says that a link goes on working, and that it stops. Stems, so a text can be reworded. */
export const EARLIER_LINK: Record<Locale, { works: RegExp; ends: RegExp }> = {
  es: { works: /(sigu|seguir)\S* funcionando/i, ends: /dej\S+ de funcionar|ya no funciona/i },
  en: { works: /keeps? working/i, ends: /stops? working|no longer works?/i },
  ca: { works: /continu\S+ funcionant/i, ends: /deix\S+ de funcionar|ja no funciona/i },
  fr: { works: /continue\S* (de|à) fonctionner/i, ends: /cess\S+ de fonctionner|ne fonctionne\S* plus/i },
  de: { works: /funktionier\S* (\S+ ){0,2}weiter/i, ends: /funktionier\S* (\S+ ){0,2}nicht mehr/i },
  it: { works: /continu\S+ a funzionare/i, ends: /smett\S+ di funzionare|non funzion\S+ più/i },
  pt: { works: /continu\S+ a funcionar/i, ends: /deix\S+ de funcionar|já não funciona/i },
};
